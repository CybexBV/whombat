// Multi-step KNX setup flow:
// 1. Choose or probe the KNX/IP interface (UDP tunnelling, TCP tunnelling, or multicast routing).
//    Refuses secure-only interfaces with `unsupported_model`.
// 2. Import an ETS Group Address export (XML or CSV) or an unencrypted `.knxproj` archive.
//    Refuses password-protected `.knxproj` files with `bad_file` + `knx.protected_project_hint`.
// 3. Choose which grouped devices / functions to bring into Whombat House.
import type { HouseSetupAnswer, HouseSetupStep, HouseTextKey } from '@whombat/core';
import { z } from 'zod';
import type { IntegrationContext, SetupResult } from '../integration.js';
import { type KnxConnectionMode, probeKnxInterface } from './client.js';
import { parseEtsFile } from './ets.js';
import { groupEtsProject, type KnxDeviceConfig, KnxDeviceConfigSchema } from './mapping.js';
import { isMulticastIpv4, KNX_DEFAULT_PORT, KNX_MULTICAST_ADDRESS } from './protocol.js';
import type { KnxTransportFactory } from './transport.js';

export const KNX_CONFIG_VERSION = 1;
export const KNX_IMPORT_MAX_BYTES = 16 * 1024 * 1024;
const MAX_SETUP_CHOICES = 2000;

export const KNX_TEXT_KEYS = [
  'knx.interface',
  'knx.interface.host',
  'knx.interface.host_hint',
  'knx.interface.port',
  'knx.interface.mode',
  'knx.interface.mode.tunnel_udp',
  'knx.interface.mode.tunnel_tcp',
  'knx.interface.mode.routing',
  'knx.interface.multicast',
  'knx.interface.multicast_hint',
  'knx.import_file',
  'knx.choose_devices',
  'knx.protected_project_hint',
  'knx.import_file_invalid_hint',
  'knx.secure_only_hint',
  'knx.no_tunnel_slots_hint',
  'knx.choose_at_least_one_hint',
] as const satisfies readonly HouseTextKey[];

export const KnxConfigSchema = z.object({
  mode: z.enum(['tunnel_udp', 'tunnel_tcp', 'routing']),
  host: z.string().max(255),
  port: z.number().int().min(1).max(65535),
  multicastAddress: z.string().max(64).default(KNX_MULTICAST_ADDRESS),
  individualAddress: z.string().max(32).default('0.0.0'),
  serialNumber: z.string().max(32).default(''),
  name: z.string().min(1).max(120),
  devices: z.array(KnxDeviceConfigSchema).min(1),
});
export type KnxConfig = z.infer<typeof KnxConfigSchema>;

interface ResolvedInterface {
  key: string;
  name: string;
  mode: KnxConnectionMode;
  host: string;
  port: number;
  multicastAddress: string;
  individualAddress: string;
  serialNumber: string;
}

type KnxSetupState =
  | { stage: 'interface' }
  | { stage: 'import'; iface: ResolvedInterface }
  | { stage: 'choose'; iface: ResolvedInterface; candidates: KnxDeviceConfig[] };

function interfaceFormStep(defaults?: {
  host?: string;
  port?: number;
  mode?: KnxConnectionMode;
  multicast?: string;
}): HouseSetupStep {
  return {
    kind: 'form',
    stepKey: 'knx.interface',
    fields: [
      {
        key: 'host',
        kind: 'host',
        labelKey: 'knx.interface.host',
        hintKey: 'knx.interface.host_hint',
        optional: true,
        ...(defaults?.host ? { value: defaults.host } : {}),
      },
      {
        key: 'port',
        kind: 'number',
        labelKey: 'knx.interface.port',
        optional: true,
        value: defaults?.port ?? KNX_DEFAULT_PORT,
      },
      {
        key: 'mode',
        kind: 'select',
        labelKey: 'knx.interface.mode',
        optional: false,
        options: ['tunnel_udp', 'tunnel_tcp', 'routing'],
        value: defaults?.mode ?? 'tunnel_udp',
      },
      {
        key: 'multicast',
        kind: 'host',
        labelKey: 'knx.interface.multicast',
        hintKey: 'knx.interface.multicast_hint',
        optional: true,
        value: defaults?.multicast ?? KNX_MULTICAST_ADDRESS,
      },
    ],
  };
}

function importFileStep(): HouseSetupStep {
  return {
    kind: 'file',
    stepKey: 'knx.import_file',
    accept: ['.xml', '.csv', '.knxproj'],
    maxBytes: KNX_IMPORT_MAX_BYTES,
  };
}

function chooseDevicesStep(candidates: readonly KnxDeviceConfig[]): HouseSetupStep {
  return {
    kind: 'choose',
    stepKey: 'knx.choose_devices',
    choices: candidates.slice(0, MAX_SETUP_CHOICES).map((dev) => ({
      key: dev.key,
      name: formatDeviceChoice(dev),
      chosen: true,
    })),
  };
}

function formatDeviceChoice(dev: KnxDeviceConfig): string {
  const firstGa = firstGaOf(dev);
  const prefix = dev.suggestedRoom ? `${dev.suggestedRoom} · ` : '';
  const suffix = firstGa ? ` (${firstGa})` : '';
  return `${prefix}${dev.name}${suffix}`.slice(0, 160);
}

function firstGaOf(dev: KnxDeviceConfig): string | null {
  const cap = dev.capabilities[0];
  if (!cap) return null;
  const a = cap.addresses;
  return (
    a.switchGa?.ga ??
    a.moveGa?.ga ??
    a.positionGa?.ga ??
    a.setpointGa?.ga ??
    a.temperatureGa?.ga ??
    a.valueGa?.ga ??
    a.switchStatusGa?.ga ??
    null
  );
}

function parseHostAndPort(raw: string): { host: string; port: number } {
  const trimmed = raw.trim();
  const colon = trimmed.lastIndexOf(':');
  if (colon > 0 && !trimmed.includes(']')) {
    const maybePort = Number.parseInt(trimmed.slice(colon + 1), 10);
    if (Number.isInteger(maybePort) && maybePort >= 1 && maybePort <= 65535) {
      return { host: trimmed.slice(0, colon).trim(), port: maybePort };
    }
  }
  return { host: trimmed, port: KNX_DEFAULT_PORT };
}

function decodeBase64Strict(b64: string): Uint8Array | null {
  const cleaned = b64.replace(/\s+/g, '');
  if (!cleaned || cleaned.length % 4 === 1) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) return null;
  const buf = Buffer.from(cleaned, 'base64');
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

async function resolveAndProbeInterface(
  ctx: IntegrationContext,
  transport: KnxTransportFactory,
  opts: {
    host: string;
    port: number;
    mode: 'auto' | KnxConnectionMode;
    multicast: string;
    fallbackKey?: string;
    fallbackName?: string;
    retryStep: boolean;
  },
): Promise<SetupResult<KnxConfig>> {
  const probe = await probeKnxInterface(ctx, transport, {
    host: opts.host,
    port: opts.port,
    mode: opts.mode,
    verifyTunnel: opts.mode !== 'routing',
  });

  if (!probe.ok) {
    if (probe.reason === 'secure_only') {
      return {
        kind: 'error',
        errorCode: 'unsupported_model',
        hintKey: 'knx.secure_only_hint',
        detail: probe.detail,
        step: opts.retryStep
          ? interfaceFormStep({
              host: opts.host,
              port: opts.port,
              mode: opts.mode === 'auto' ? 'tunnel_udp' : opts.mode,
              multicast: opts.multicast,
            })
          : null,
        state: opts.retryStep ? ({ stage: 'interface' } satisfies KnxSetupState) : null,
      };
    }
    if (probe.reason === 'no_more_connections') {
      return {
        kind: 'error',
        errorCode: 'refused',
        hintKey: 'knx.no_tunnel_slots_hint',
        detail: probe.detail,
        step: interfaceFormStep({
          host: opts.host,
          port: opts.port,
          mode: opts.mode === 'auto' ? 'tunnel_udp' : opts.mode,
          multicast: opts.multicast,
        }),
        state: { stage: 'interface' } satisfies KnxSetupState,
      };
    }
    if (probe.reason === 'unsupported') {
      return {
        kind: 'error',
        errorCode: 'unsupported_model',
        detail: probe.detail,
        step: opts.retryStep
          ? interfaceFormStep({
              host: opts.host,
              port: opts.port,
              mode: opts.mode === 'auto' ? 'tunnel_udp' : opts.mode,
              multicast: opts.multicast,
            })
          : null,
        state: opts.retryStep ? ({ stage: 'interface' } satisfies KnxSetupState) : null,
      };
    }
    return {
      kind: 'error',
      errorCode: 'not_reached',
      detail: probe.detail,
      step: interfaceFormStep({
        host: opts.host,
        port: opts.port,
        mode: opts.mode === 'auto' ? 'tunnel_udp' : opts.mode,
        multicast: opts.multicast,
      }),
      state: { stage: 'interface' } satisfies KnxSetupState,
    };
  }

  const resolvedMode: KnxConnectionMode =
    opts.mode !== 'auto' ? opts.mode : probe.iface.supportsTunnelling ? 'tunnel_udp' : 'routing';

  const resolved: ResolvedInterface = {
    key: probe.iface.key || opts.fallbackKey || `knx:${opts.host}:${opts.port}`,
    name: probe.iface.name || opts.fallbackName || `KNX/IP (${opts.host})`,
    mode: resolvedMode,
    host: opts.host,
    port: opts.port,
    multicastAddress:
      opts.multicast && isMulticastIpv4(opts.multicast) ? opts.multicast : probe.iface.multicastAddress,
    individualAddress: probe.iface.individualAddress,
    serialNumber: probe.iface.serialNumber,
  };

  return {
    kind: 'step',
    step: importFileStep(),
    state: { stage: 'import', iface: resolved } satisfies KnxSetupState,
  };
}

export async function beginKnxSetup(
  ctx: IntegrationContext,
  transport: KnxTransportFactory,
  from: {
    found: { key: string; name: string; host: string | null; port: number | null } | null;
    host: string | null;
  },
): Promise<SetupResult<KnxConfig>> {
  if (from.found) {
    if (!from.found.host) {
      return {
        kind: 'step',
        step: interfaceFormStep(),
        state: { stage: 'interface' } satisfies KnxSetupState,
      };
    }
    return resolveAndProbeInterface(ctx, transport, {
      host: from.found.host,
      port: from.found.port ?? KNX_DEFAULT_PORT,
      mode: 'auto',
      multicast: KNX_MULTICAST_ADDRESS,
      fallbackKey: from.found.key,
      fallbackName: from.found.name,
      retryStep: false,
    });
  }

  if (from.host && from.host.trim().length > 0) {
    const { host, port } = parseHostAndPort(from.host);
    return resolveAndProbeInterface(ctx, transport, {
      host,
      port,
      mode: 'auto',
      multicast: KNX_MULTICAST_ADDRESS,
      retryStep: true,
    });
  }

  return {
    kind: 'step',
    step: interfaceFormStep(),
    state: { stage: 'interface' } satisfies KnxSetupState,
  };
}

export async function continueKnxSetup(
  ctx: IntegrationContext,
  transport: KnxTransportFactory,
  rawState: unknown,
  answer: HouseSetupAnswer,
): Promise<SetupResult<KnxConfig>> {
  const state = rawState as KnxSetupState | null;
  if (!state || typeof state !== 'object' || !('stage' in state)) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: null,
      step: interfaceFormStep(),
      state: { stage: 'interface' } satisfies KnxSetupState,
    };
  }

  if (state.stage === 'interface') {
    if (answer.kind !== 'form') {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: null,
        step: interfaceFormStep(),
        state,
      };
    }
    const rawHost = typeof answer.values.host === 'string' ? answer.values.host.trim() : '';
    const rawMode = typeof answer.values.mode === 'string' ? answer.values.mode : 'tunnel_udp';
    const mode: KnxConnectionMode =
      rawMode === 'tunnel_tcp' || rawMode === 'routing' ? rawMode : 'tunnel_udp';
    const rawPort = answer.values.port;
    const portNum =
      typeof rawPort === 'number'
        ? rawPort
        : typeof rawPort === 'string' && rawPort.trim()
          ? Number.parseInt(rawPort.trim(), 10)
          : KNX_DEFAULT_PORT;
    const rawMulticast =
      typeof answer.values.multicast === 'string' && answer.values.multicast.trim()
        ? answer.values.multicast.trim()
        : KNX_MULTICAST_ADDRESS;

    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: null,
        step: interfaceFormStep({ host: rawHost, mode, multicast: rawMulticast }),
        state,
      };
    }

    if (mode === 'routing') {
      if (!isMulticastIpv4(rawMulticast)) {
        return {
          kind: 'error',
          errorCode: 'refused',
          detail: null,
          step: interfaceFormStep({ host: rawHost, port: portNum, mode, multicast: rawMulticast }),
          state,
        };
      }
      if (rawHost) {
        return resolveAndProbeInterface(ctx, transport, {
          host: rawHost,
          port: portNum,
          mode: 'routing',
          multicast: rawMulticast,
          retryStep: true,
        });
      }
      const iface: ResolvedInterface = {
        key: `knx:routing:${rawMulticast}:${portNum}`,
        name: `KNX/IP Routing (${rawMulticast})`,
        mode: 'routing',
        host: '',
        port: portNum,
        multicastAddress: rawMulticast,
        individualAddress: '15.15.250',
        serialNumber: '',
      };
      return {
        kind: 'step',
        step: importFileStep(),
        state: { stage: 'import', iface } satisfies KnxSetupState,
      };
    }

    if (!rawHost) {
      return {
        kind: 'error',
        errorCode: 'not_reached',
        detail: null,
        step: interfaceFormStep({ port: portNum, mode, multicast: rawMulticast }),
        state,
      };
    }

    const parsed = parseHostAndPort(rawHost);
    const effectivePort =
      rawPort === undefined || rawPort === '' || portNum === KNX_DEFAULT_PORT ? parsed.port : portNum;

    return resolveAndProbeInterface(ctx, transport, {
      host: parsed.host,
      port: effectivePort,
      mode,
      multicast: rawMulticast,
      retryStep: true,
    });
  }

  if (state.stage === 'import') {
    if (answer.kind !== 'file') {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: null,
        step: importFileStep(),
        state,
      };
    }

    const bytes = decodeBase64Strict(answer.contentBase64);
    if (!bytes || bytes.length === 0 || bytes.length > KNX_IMPORT_MAX_BYTES) {
      return {
        kind: 'error',
        errorCode: 'bad_file',
        hintKey: 'knx.import_file_invalid_hint',
        detail: null,
        step: importFileStep(),
        state,
      };
    }

    const parsed = parseEtsFile(answer.name, bytes);
    if (!parsed.ok) {
      return {
        kind: 'error',
        errorCode: 'bad_file',
        hintKey:
          parsed.reason === 'password_protected'
            ? 'knx.protected_project_hint'
            : 'knx.import_file_invalid_hint',
        detail: parsed.detail,
        step: importFileStep(),
        state,
      };
    }

    const candidates = groupEtsProject(parsed.project);
    if (candidates.length === 0) {
      return {
        kind: 'error',
        errorCode: 'bad_file',
        hintKey: 'knx.import_file_invalid_hint',
        detail: null,
        step: importFileStep(),
        state,
      };
    }

    return {
      kind: 'step',
      step: chooseDevicesStep(candidates),
      state: { stage: 'choose', iface: state.iface, candidates } satisfies KnxSetupState,
    };
  }

  if (state.stage === 'choose') {
    if (answer.kind !== 'choose') {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: null,
        step: chooseDevicesStep(state.candidates),
        state,
      };
    }

    const picked = new Set(answer.keys);
    const selected = state.candidates.filter((d) => picked.has(d.key));
    if (selected.length === 0) {
      return {
        kind: 'error',
        errorCode: 'refused',
        hintKey: 'knx.choose_at_least_one_hint',
        detail: null,
        step: chooseDevicesStep(state.candidates),
        state,
      };
    }

    const config = KnxConfigSchema.parse({
      mode: state.iface.mode,
      host: state.iface.host,
      port: state.iface.port,
      multicastAddress: state.iface.multicastAddress,
      individualAddress: state.iface.individualAddress,
      serialNumber: state.iface.serialNumber,
      name: state.iface.name,
      devices: selected,
    });

    return {
      kind: 'done',
      config,
      title: config.name.slice(0, 120),
      uniqueKey: state.iface.key,
    };
  }

  return {
    kind: 'error',
    errorCode: 'failed',
    detail: null,
    step: null,
    state: null,
  };
}
