// Discovery and multi-step setup flow for Nibe heat pumps (connection -> point gateway for NibeGW -> CSV -> choose).
import { createSocket } from 'node:dgram';
import { isIPv4 } from 'node:net';
import type {
  HouseNativeFound,
  HouseNibeRelaySetting,
  HouseSetupAnswer,
  HouseSetupErrorCode,
  HouseSetupStep,
} from '@whombat/core';
import type { IntegrationContext, SetupResult } from '../integration.js';
import { parseNibeCsv } from './csv.js';
import { isPreselectedRegister, isWritableOwnerSetting } from './mapping.js';
import { ModbusError, ModbusTcpClient, type TcpConnector } from './modbus.js';
import {
  type HostResolver,
  NIBE_PROBE_FALLBACK_REGISTER,
  NIBE_WORD_SWAP_REGISTER,
  NibeGwClient,
  NibeGwError,
  resolveHostIpv4,
  type UdpSocketFactory,
} from './nibegw.js';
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
  type NibeWordOrder,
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
  'nibe.connection.unit_id',
  'nibe.connection.unit_id_hint',
  'nibe.point_gateway',
  'nibe.point_gateway_unanswered',
  'nibe.point_gateway.box_address',
  'nibe.point_gateway.box_address_hint',
  'nibe.point_gateway.listen_port',
  'nibe.point_gateway.listen_port_hint',
  'nibe.point_gateway.relay_host',
  'nibe.point_gateway.relay_host_hint',
  'nibe.point_gateway.relay_port',
  'nibe.point_gateway.relay_port_hint',
  'nibe.register_export',
  'nibe.choose_registers',
] as const;

export interface NibeSetupDeps {
  udpSocketFactory?: UdpSocketFactory;
  tcpConnector?: TcpConnector;
  resolveHost?: HostResolver;
  localAddress?: (peerHost: string) => string | null | Promise<string | null>;
  hasActiveNibeGw?: () => boolean;
  probeTimeoutMs?: number;
  probeMaxAttempts?: number;
  mdnsWaitMs?: number;
}

const DEFAULT_PROBE_TIMEOUT_MS = 5_000;
const DEFAULT_PROBE_MAX_ATTEMPTS = 3;
const DEFAULT_MDNS_WAIT_MS = 2_000;
const VALID_HOST_RE = /^[a-zA-Z0-9._:-]+$/;
const NIBE_NAME_RE = /nibe/i;

function firstIpv4(addresses: readonly string[], fallback: string): string {
  const v4 = addresses.find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
  return v4 ?? addresses[0] ?? fallback;
}

/**
 * Asks the OS routing table which local IPv4 address reaches `targetIp` by connecting a UDPv4 socket
 * without sending any packet, then reading `socket.address()`.
 */
export async function detectRouteIpv4(
  targetIp: string,
  targetPort = NIBEGW_DEFAULT_READ_PORT,
): Promise<string | null> {
  if (!isIPv4(targetIp)) return null;
  const socket = createSocket('udp4');
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => reject(err);
      socket.once('error', onError);
      socket.connect(targetPort, targetIp, () => {
        socket.off('error', onError);
        resolve();
      });
    });
    const addr = socket.address().address;
    return isIPv4(addr) && addr !== '0.0.0.0' ? addr : null;
  } catch {
    return null;
  } finally {
    try {
      socket.close();
    } catch {
      // Ignore close error on failed socket.
    }
  }
}

async function resolveBoxAddress(
  ctx: IntegrationContext,
  targetIp: string,
  deps: NibeSetupDeps,
): Promise<string | null> {
  if (deps.localAddress) {
    return await deps.localAddress(targetIp);
  }
  if (ctx.localAddress) {
    return ctx.localAddress;
  }
  return detectRouteIpv4(targetIp, NIBEGW_DEFAULT_READ_PORT);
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
      port: MODBUS_DEFAULT_PORT,
      alreadySetUp: false,
    });
  }

  return [...found.values()];
}

interface ConnectionDefaults {
  transport: NibeTransportKind;
  host?: string;
  name?: string;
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
      phase: 'point_gateway';
      foundKey: string | null;
      foundModel: string | null;
      host: string;
      name: string | null;
      boxAddress: string | null;
      relayHost?: string;
      relayPort?: number;
    }
  | {
      phase: 'register_export';
      foundKey: string | null;
      transport: NibeTransportKind;
      host: string;
      name: string | null;
      model: string | null;
      unitId: number;
      readWordOrder: NibeWordOrder;
      relay: HouseNibeRelaySetting | null;
    }
  | {
      phase: 'choose_registers';
      foundKey: string | null;
      transport: NibeTransportKind;
      host: string;
      name: string | null;
      model: string | null;
      unitId: number;
      readWordOrder: NibeWordOrder;
      relay: HouseNibeRelaySetting | null;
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

function pointGatewayStep(
  boxAddress: string | null,
  readsUnanswered = false,
  defaults?: { relayHost?: string; relayPort?: number },
): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: readsUnanswered ? 'nibe.point_gateway_unanswered' : 'nibe.point_gateway',
    fields: [
      {
        key: 'boxAddress',
        kind: 'host',
        labelKey: 'nibe.point_gateway.box_address',
        hintKey: 'nibe.point_gateway.box_address_hint',
        optional: true,
        readOnly: true,
        ...(boxAddress ? { value: boxAddress } : {}),
      },
      {
        key: 'listenPort',
        kind: 'number',
        labelKey: 'nibe.point_gateway.listen_port',
        hintKey: 'nibe.point_gateway.listen_port_hint',
        optional: true,
        readOnly: true,
        value: NIBEGW_DEFAULT_LISTEN_PORT,
      },
      {
        key: 'relayHost',
        kind: 'host',
        labelKey: 'nibe.point_gateway.relay_host',
        hintKey: 'nibe.point_gateway.relay_host_hint',
        optional: true,
        ...(defaults?.relayHost ? { value: defaults.relayHost } : {}),
      },
      {
        key: 'relayPort',
        kind: 'number',
        labelKey: 'nibe.point_gateway.relay_port',
        hintKey: 'nibe.point_gateway.relay_port_hint',
        optional: true,
        value: defaults?.relayPort ?? NIBEGW_DEFAULT_LISTEN_PORT,
      },
    ],
  };
}

function registerExportStep(): HouseSetupStep {
  return {
    kind: 'file',
    stepKey: 'nibe.register_export',
    accept: ['.csv', '.tsv', 'text/csv', 'text/tab-separated-values'],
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

/** Extracts an OS/socket error string (e.g. `ECONNREFUSED`, `EADDRINUSE`) or returns null. */
function systemErrorDetail(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  const msg = err.message.trim();
  return msg ? msg.slice(0, 300) : null;
}

async function probeModbusTcp(
  ctx: IntegrationContext,
  opts: { host: string; unitId: number },
  deps: NibeSetupDeps,
): Promise<
  { ok: true; model: string | null } | { ok: false; errorCode: HouseSetupErrorCode; detail: string | null }
> {
  const timeoutMs = deps.probeTimeoutMs ?? MODBUS_DEFAULT_TIMEOUT_MS;
  let client: ModbusTcpClient | null = null;
  try {
    client = await ModbusTcpClient.connect({
      host: opts.host,
      port: MODBUS_DEFAULT_PORT,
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
        return { ok: false, errorCode: 'timed_out', detail: null };
      }
      if (err.reason === 'unreachable') {
        return { ok: false, errorCode: 'not_reached', detail: err.message || null };
      }
      if (err.reason === 'closed') {
        return { ok: false, errorCode: 'not_reached', detail: null };
      }
      if (err.reason === 'exception') {
        return { ok: false, errorCode: 'refused', detail: err.message || null };
      }
      return { ok: false, errorCode: 'refused', detail: null };
    }
    return { ok: false, errorCode: 'not_reached', detail: systemErrorDetail(err) };
  } finally {
    client?.close();
  }
}

function isAddrInUseError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (err as NodeJS.ErrnoException).code === 'EADDRINUSE' || /\bEADDRINUSE\b/.test(err.message);
}

type NibeGwProbeResult =
  | { ok: true; model: string | null; readWordOrder: NibeWordOrder }
  | { ok: false; errorCode: HouseSetupErrorCode; detail: string | null; readsUnanswered: boolean };

async function readProbeRegisterWithRetries(
  client: NibeGwClient,
  registerId: number,
  timeoutMs: number,
  maxAttempts: number,
  signal: AbortSignal,
): Promise<
  | { ok: true; raw32: number }
  | { ok: false; reason: 'timeout' | 'closed' }
  | { ok: false; reason: 'send_failed'; detail: string | null }
> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (signal.aborted) return { ok: false, reason: 'closed' };
    try {
      const raw32 = await client.readRegister(registerId, timeoutMs);
      return { ok: true, raw32 };
    } catch (err) {
      if (err instanceof NibeGwError && err.reason === 'send_failed') {
        return { ok: false, reason: 'send_failed', detail: err.message || null };
      }
      if (signal.aborted || (err instanceof NibeGwError && err.reason === 'closed')) {
        return { ok: false, reason: 'closed' };
      }
    }
  }
  return { ok: false, reason: 'timeout' };
}

async function probeNibeGw(
  ctx: IntegrationContext,
  opts: { host: string },
  deps: NibeSetupDeps,
): Promise<NibeGwProbeResult> {
  if (deps.hasActiveNibeGw?.()) {
    return { ok: false, errorCode: 'already_set_up', detail: null, readsUnanswered: false };
  }

  const readTimeoutMs = deps.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const maxAttempts = Math.max(1, deps.probeMaxAttempts ?? DEFAULT_PROBE_MAX_ATTEMPTS);

  let client: NibeGwClient | null = null;
  let sawAnyFrame = false;
  let model: string | null = null;

  const onAbort = () => {
    void client?.close().catch(() => undefined);
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  try {
    try {
      client = await NibeGwClient.open({
        host: opts.host,
        listenPort: NIBEGW_DEFAULT_LISTEN_PORT,
        readPort: NIBEGW_DEFAULT_READ_PORT,
        writePort: NIBEGW_DEFAULT_WRITE_PORT,
        ctx,
        socketFactory: deps.udpSocketFactory,
        resolveHost: deps.resolveHost,
        onValidFrame: (frame) => {
          if (frame.kind === 'ignored') return;
          sawAnyFrame = true;
          if (frame.kind === 'product_info' && frame.model) {
            model = frame.model;
          }
        },
      });
    } catch (err) {
      if (err instanceof NibeGwError && err.reason === 'resolve_failed') {
        return { ok: false, errorCode: 'not_reached', detail: null, readsUnanswered: false };
      }
      if (isAddrInUseError(err)) {
        return { ok: false, errorCode: 'already_set_up', detail: null, readsUnanswered: false };
      }
      return { ok: false, errorCode: 'refused', detail: systemErrorDetail(err), readsUnanswered: false };
    }

    if (ctx.signal.aborted) {
      return { ok: false, errorCode: 'timed_out', detail: null, readsUnanswered: false };
    }

    // Actively prove the gateway answers Whombat's 0x69 reads: give 48852 the full timeout and retry up to
    // 3 times before falling back to 40004. 48852 = 1 -> low_first; 48852 = 0 -> high_first.
    const swapRead = await readProbeRegisterWithRetries(
      client,
      NIBE_WORD_SWAP_REGISTER,
      readTimeoutMs,
      maxAttempts,
      ctx.signal,
    );
    if (swapRead.ok) {
      const readWordOrder: NibeWordOrder = (swapRead.raw32 & 0xff) === 0 ? 'high_first' : 'low_first';
      return { ok: true, model, readWordOrder };
    }
    if (swapRead.reason === 'send_failed') {
      return { ok: false, errorCode: 'not_reached', detail: swapRead.detail, readsUnanswered: false };
    }
    if (swapRead.reason === 'closed') {
      return { ok: false, errorCode: 'timed_out', detail: null, readsUnanswered: false };
    }

    // Fallback to universal BT1 outdoor temperature register (40004) in case 48852 is absent; default low_first.
    const fallbackRead = await readProbeRegisterWithRetries(
      client,
      NIBE_PROBE_FALLBACK_REGISTER,
      readTimeoutMs,
      maxAttempts,
      ctx.signal,
    );
    if (fallbackRead.ok) {
      return { ok: true, model, readWordOrder: 'low_first' };
    }
    if (fallbackRead.reason === 'send_failed') {
      return { ok: false, errorCode: 'not_reached', detail: fallbackRead.detail, readsUnanswered: false };
    }
    if (sawAnyFrame) {
      return { ok: false, errorCode: 'refused', detail: null, readsUnanswered: true };
    }
    return { ok: false, errorCode: 'timed_out', detail: null, readsUnanswered: false };
  } finally {
    ctx.signal.removeEventListener('abort', onAbort);
    await client?.close().catch(() => undefined);
  }
}

export async function beginNibeSetup(
  _ctx: IntegrationContext,
  from: { found: HouseNativeFound | null; host: string | null },
): Promise<SetupResult<NibeConfig>> {
  const isFoundModbus = Boolean(from.found?.key.startsWith('modbus:'));
  const transport: NibeTransportKind = isFoundModbus ? 'modbus_tcp' : 'nibegw';
  const host = from.found?.host ?? from.host ?? undefined;

  const defaults: ConnectionDefaults = {
    transport,
    ...(host ? { host } : {}),
    ...(from.found?.name ? { name: from.found.name } : {}),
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
      detail: null,
      step: null,
      state: null,
    };
  }

  if (state.phase === 'connection') {
    if (answer.kind !== 'form') {
      return errorResult('refused', null, connectionStep(state.defaults), state);
    }

    const transportRaw = answer.values.transport;
    const transport: NibeTransportKind | null =
      transportRaw === 'nibegw' || transportRaw === 'modbus_tcp' ? transportRaw : null;
    if (!transport) {
      return errorResult('refused', null, connectionStep(state.defaults), state);
    }

    const hostRaw = typeof answer.values.host === 'string' ? answer.values.host.trim() : '';
    if (!hostRaw || hostRaw.length > 255 || !VALID_HOST_RE.test(hostRaw)) {
      return errorResult(
        'refused',
        null,
        connectionStep({ ...state.defaults, transport, host: hostRaw || undefined }),
        state,
      );
    }

    const nameRaw = typeof answer.values.name === 'string' ? answer.values.name.trim().slice(0, 120) : '';
    const unitId = parseOptionalInt(answer.values.unitId, 0, 255, MODBUS_DEFAULT_UNIT_ID);
    const retryDefaults: ConnectionDefaults = {
      transport,
      host: hostRaw,
      ...(nameRaw ? { name: nameRaw } : {}),
      ...(unitId !== null ? { unitId } : {}),
    };

    if (unitId === null) {
      return errorResult('refused', null, connectionStep(retryDefaults), {
        ...state,
        defaults: retryDefaults,
      });
    }

    if (transport === 'nibegw') {
      if (deps.hasActiveNibeGw?.()) {
        return errorResult('already_set_up', null, connectionStep(retryDefaults), {
          ...state,
          defaults: retryDefaults,
        });
      }

      // Verify the gateway hostname resolves before asking the owner to point it at this box.
      const resolver = deps.resolveHost ?? resolveHostIpv4;
      let targetIp: string;
      try {
        const addrs = await resolver(hostRaw);
        const first = addrs[0];
        if (!first) {
          return errorResult('not_reached', null, connectionStep(retryDefaults), {
            ...state,
            defaults: retryDefaults,
          });
        }
        targetIp = first;
      } catch (err) {
        return errorResult('not_reached', systemErrorDetail(err), connectionStep(retryDefaults), {
          ...state,
          defaults: retryDefaults,
        });
      }

      const boxAddress = await resolveBoxAddress(ctx, targetIp, deps);
      const nextState: SetupState = {
        phase: 'point_gateway',
        foundKey: state.foundKey,
        foundModel: state.foundModel,
        host: hostRaw,
        name: nameRaw || null,
        boxAddress,
      };
      return { kind: 'step', step: pointGatewayStep(boxAddress, false), state: nextState };
    }

    const probe = await probeModbusTcp(ctx, { host: hostRaw, unitId }, deps);
    if (!probe.ok) {
      return errorResult(probe.errorCode, probe.detail, connectionStep(retryDefaults), {
        ...state,
        defaults: retryDefaults,
      });
    }

    const nextState: SetupState = {
      phase: 'register_export',
      foundKey: state.foundKey,
      transport: 'modbus_tcp',
      host: hostRaw,
      name: nameRaw || null,
      model: probe.model ?? state.foundModel,
      unitId,
      readWordOrder: 'low_first',
      relay: null,
    };
    return { kind: 'step', step: registerExportStep(), state: nextState };
  }

  if (state.phase === 'point_gateway') {
    if (answer.kind !== 'form') {
      return errorResult('refused', null, pointGatewayStep(state.boxAddress, false, state), state);
    }

    const relayHostRaw = typeof answer.values.relayHost === 'string' ? answer.values.relayHost.trim() : '';
    const relayPort = parseOptionalInt(answer.values.relayPort, 1, 65_535, NIBEGW_DEFAULT_LISTEN_PORT);
    const retryState: SetupState = {
      ...state,
      ...(relayHostRaw ? { relayHost: relayHostRaw } : {}),
      ...(relayPort !== null ? { relayPort } : {}),
    };
    let relay: HouseNibeRelaySetting | null = null;
    if (relayHostRaw) {
      if (
        relayHostRaw.length > 255 ||
        !VALID_HOST_RE.test(relayHostRaw) ||
        relayHostRaw.toLowerCase() === state.host.toLowerCase() ||
        relayPort === null
      ) {
        return errorResult(
          'refused',
          null,
          pointGatewayStep(state.boxAddress, false, retryState),
          retryState,
        );
      }
      relay = { targetHost: relayHostRaw, targetPort: relayPort, readOnly: true };
    }

    const probe = await probeNibeGw(ctx, { host: state.host }, deps);
    if (!probe.ok) {
      return errorResult(
        probe.errorCode,
        probe.detail,
        pointGatewayStep(state.boxAddress, probe.readsUnanswered, retryState),
        retryState,
      );
    }

    const nextState: SetupState = {
      phase: 'register_export',
      foundKey: state.foundKey,
      transport: 'nibegw',
      host: state.host,
      name: state.name,
      model: probe.model ?? state.foundModel,
      unitId: MODBUS_DEFAULT_UNIT_ID,
      readWordOrder: probe.readWordOrder,
      relay,
    };
    return { kind: 'step', step: registerExportStep(), state: nextState };
  }

  if (state.phase === 'register_export') {
    if (answer.kind !== 'file') {
      return errorResult('bad_file', null, registerExportStep(), state);
    }
    const bytes = decodeBase64Strict(answer.contentBase64);
    if (!bytes) {
      return errorResult('bad_file', null, registerExportStep(), state);
    }
    const parsed = parseNibeCsv(bytes, { transport: state.transport });
    if (!parsed.ok) {
      return errorResult('bad_file', null, registerExportStep(), state);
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
      unitId: state.unitId,
      readWordOrder: state.readWordOrder,
      relay: state.relay,
      registers: ordered,
    };
    return { kind: 'step', step: chooseRegistersStep(state.transport, ordered), state: nextState };
  }

  if (state.phase === 'choose_registers') {
    if (answer.kind !== 'choose') {
      return errorResult('refused', null, chooseRegistersStep(state.transport, state.registers), state);
    }

    const wanted = new Set(answer.keys);
    const chosen = state.registers.filter((r) => wanted.has(registerKey(state.transport, r)));
    if (chosen.length === 0) {
      return errorResult('refused', null, chooseRegistersStep(state.transport, state.registers), state);
    }

    const expectedPrefix = state.transport === 'nibegw' ? 'nibegw:' : 'modbus:';
    const uniqueKey = state.foundKey?.startsWith(expectedPrefix)
      ? state.foundKey
      : state.transport === 'nibegw'
        ? `nibegw:${state.host.toLowerCase()}:${NIBEGW_DEFAULT_LISTEN_PORT}`
        : `modbus:${state.host.toLowerCase()}:${MODBUS_DEFAULT_PORT}:${state.unitId}`;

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
            listenPort: NIBEGW_DEFAULT_LISTEN_PORT,
            readPort: NIBEGW_DEFAULT_READ_PORT,
            writePort: NIBEGW_DEFAULT_WRITE_PORT,
            readWordOrder: state.readWordOrder,
            pollIntervalMs: NIBEGW_DEFAULT_POLL_INTERVAL_MS,
            staleAfterMs: NIBEGW_DEFAULT_STALE_AFTER_MS,
            ...(state.relay ? { relay: state.relay } : {}),
            registers: chosen,
          })
        : NibeConfig.parse({
            transport: 'modbus_tcp',
            deviceKey,
            name: title,
            model: state.model,
            host: state.host,
            port: MODBUS_DEFAULT_PORT,
            unitId: state.unitId,
            readWordOrder: 'low_first',
            writeWordOrder: 'high_first',
            pollIntervalMs: MODBUS_DEFAULT_POLL_INTERVAL_MS,
            registerDelayMs: MODBUS_DEFAULT_REGISTER_DELAY_MS,
            registers: chosen,
          });

    return { kind: 'done', config, title, uniqueKey };
  }

  return {
    kind: 'error',
    errorCode: 'failed',
    detail: null,
    step: null,
    state: null,
  };
}
