// Multi-step KNX setup flow:
// 1. Choose or probe the KNX/IP interface (UDP tunnelling, TCP tunnelling, or multicast routing).
//    Refuses secure-only interfaces with `unsupported_model` and non-standard ports/multicast groups with `refused`.
// 2. Import an ETS Group Address export (XML or CSV) or an unencrypted `.knxproj` archive.
//    Refuses password-protected `.knxproj` files with `bad_file` + `knx.protected_project_hint`.
// 3. Choose which grouped devices / functions to bring into Whombat House.
import type { HouseSetupAnswer, HouseSetupStep, HouseTextKey } from '@whombat/core';
import { z } from 'zod';
import type { IntegrationContext, SetupResult } from '../integration.js';
import { type KnxConnectionMode, probeKnxInterface } from './client.js';
import { parseEtsFile } from './ets.js';
import { groupEtsProject, type KnxDeviceConfig, KnxDeviceConfigSchema } from './mapping.js';
import {
  formatIndividualAddress,
  KNX_DEFAULT_PORT,
  KNX_MULTICAST_ADDRESS,
  parseIndividualAddress,
} from './protocol.js';
import type { KnxTransportFactory } from './transport.js';

export const KNX_CONFIG_VERSION = 1;
export const KNX_IMPORT_MAX_BYTES = 16 * 1024 * 1024;
export const DEFAULT_KNX_CLIENT_ADDRESS = '15.15.250';
const MAX_SETUP_CHOICES = 2000;

export const KNX_TEXT_KEYS = [
  'knx.interface',
  'knx.interface.host',
  'knx.interface.host_hint',
  'knx.interface.mode',
  'knx.interface.mode.tunnel_udp',
  'knx.interface.mode.tunnel_tcp',
  'knx.interface.mode.routing',
  'knx.interface.client_address',
  'knx.interface.client_address_hint',
  'knx.import_file',
  'knx.choose_devices',
  'knx.protected_project_hint',
  'knx.import_file_invalid_hint',
  'knx.secure_only_hint',
  'knx.no_tunnel_slots_hint',
  'knx.unsupported_port_hint',
  'knx.invalid_client_address_hint',
  'knx.choose_at_least_one_hint',
] as const satisfies readonly HouseTextKey[];

export const KnxConfigSchema = z.object({
  mode: z.enum(['tunnel_udp', 'tunnel_tcp', 'routing']),
  host: z.string().max(255),
  /** Fixed to 3671 because the house service firewall only opens the standard KNXnet/IP port. */
  port: z.literal(KNX_DEFAULT_PORT),
  /** Fixed to 224.0.23.12 because the house service firewall only opens the standard KNX multicast group. */
  multicastAddress: z.literal(KNX_MULTICAST_ADDRESS).default(KNX_MULTICAST_ADDRESS),
  /** Display-only individual address reported by the KNX/IP interface or router itself. */
  individualAddress: z.string().max(32).default('0.0.0'),
  /** Whombat's own individual address used as cEMI source in multicast routing (never the router's). */
  clientAddress: z.string().max(32).default(DEFAULT_KNX_CLIENT_ADDRESS),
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
  port: typeof KNX_DEFAULT_PORT;
  multicastAddress: typeof KNX_MULTICAST_ADDRESS;
  individualAddress: string;
  clientAddress: string;
  serialNumber: string;
}

type KnxSetupState =
  | { stage: 'interface' }
  | { stage: 'import'; iface: ResolvedInterface }
  | { stage: 'choose'; iface: ResolvedInterface; candidates: KnxDeviceConfig[] };

function interfaceFormStep(defaults?: {
  host?: string;
  mode?: KnxConnectionMode;
  clientAddress?: string;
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
        key: 'mode',
        kind: 'select',
        labelKey: 'knx.interface.mode',
        optional: false,
        options: ['tunnel_udp', 'tunnel_tcp', 'routing'],
        value: defaults?.mode ?? 'tunnel_udp',
      },
      {
        key: 'clientAddress',
        kind: 'text',
        labelKey: 'knx.interface.client_address',
        hintKey: 'knx.interface.client_address_hint',
        optional: true,
        value: defaults?.clientAddress ?? DEFAULT_KNX_CLIENT_ADDRESS,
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

function normalizeClientAddress(raw: unknown): string | null {
  const text = typeof raw === 'string' && raw.trim() ? raw.trim() : DEFAULT_KNX_CLIENT_ADDRESS;
  const parsed = parseIndividualAddress(text);
  if (parsed === null || parsed === 0) return null;
  return formatIndividualAddress(parsed);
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
    clientAddress: string;
    fallbackKey?: string;
    fallbackName?: string;
    retryStep: boolean;
  },
): Promise<SetupResult<KnxConfig>> {
  // The house service firewall only opens standard KNX port 3671 and multicast group 224.0.23.12.
  if (opts.port !== KNX_DEFAULT_PORT || opts.multicast !== KNX_MULTICAST_ADDRESS) {
    return {
      kind: 'error',
      errorCode: 'refused',
      hintKey: 'knx.unsupported_port_hint',
      detail: null,
      step: interfaceFormStep({
        host: opts.host,
        mode: opts.mode === 'auto' ? 'tunnel_udp' : opts.mode,
        clientAddress: opts.clientAddress,
      }),
      state: { stage: 'interface' } satisfies KnxSetupState,
    };
  }

  const probe = await probeKnxInterface(ctx, transport, {
    host: opts.host,
    port: KNX_DEFAULT_PORT,
    mode: opts.mode,
    verifyTunnel: opts.mode !== 'routing',
  });

  if (!probe.ok) {
    const formDefaults = {
      host: opts.host,
      mode: opts.mode === 'auto' ? ('tunnel_udp' as const) : opts.mode,
      clientAddress: opts.clientAddress,
    };
    if (probe.reason === 'secure_only') {
      return {
        kind: 'error',
        errorCode: 'unsupported_model',
        hintKey: 'knx.secure_only_hint',
        detail: probe.detail,
        step: opts.retryStep ? interfaceFormStep(formDefaults) : null,
        state: opts.retryStep ? ({ stage: 'interface' } satisfies KnxSetupState) : null,
      };
    }
    if (probe.reason === 'no_more_connections') {
      return {
        kind: 'error',
        errorCode: 'refused',
        hintKey: 'knx.no_tunnel_slots_hint',
        detail: probe.detail,
        step: interfaceFormStep(formDefaults),
        state: { stage: 'interface' } satisfies KnxSetupState,
      };
    }
    if (probe.reason === 'unsupported') {
      return {
        kind: 'error',
        errorCode: 'unsupported_model',
        detail: probe.detail,
        step: opts.retryStep ? interfaceFormStep(formDefaults) : null,
        state: opts.retryStep ? ({ stage: 'interface' } satisfies KnxSetupState) : null,
      };
    }
    return {
      kind: 'error',
      errorCode: 'not_reached',
      detail: probe.detail,
      step: interfaceFormStep(formDefaults),
      state: { stage: 'interface' } satisfies KnxSetupState,
    };
  }

  const resolvedMode: KnxConnectionMode =
    opts.mode !== 'auto' ? opts.mode : probe.iface.supportsTunnelling ? 'tunnel_udp' : 'routing';

  if (resolvedMode === 'routing' && opts.clientAddress === probe.iface.individualAddress) {
    return {
      kind: 'error',
      errorCode: 'refused',
      hintKey: 'knx.invalid_client_address_hint',
      detail: probe.iface.individualAddress,
      step: interfaceFormStep({
        host: opts.host,
        mode: 'routing',
        clientAddress: opts.clientAddress,
      }),
      state: { stage: 'interface' } satisfies KnxSetupState,
    };
  }

  const resolved: ResolvedInterface = {
    key: probe.iface.key || opts.fallbackKey || `knx:${opts.host}:${KNX_DEFAULT_PORT}`,
    name: probe.iface.name || opts.fallbackName || `KNX/IP (${opts.host})`,
    mode: resolvedMode,
    host: opts.host,
    port: KNX_DEFAULT_PORT,
    multicastAddress: KNX_MULTICAST_ADDRESS,
    individualAddress: probe.iface.individualAddress,
    clientAddress: opts.clientAddress,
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
      clientAddress: DEFAULT_KNX_CLIENT_ADDRESS,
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
      clientAddress: DEFAULT_KNX_CLIENT_ADDRESS,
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
    const explicitPort =
      typeof rawPort === 'number'
        ? rawPort
        : typeof rawPort === 'string' && rawPort.trim()
          ? Number.parseInt(rawPort.trim(), 10)
          : KNX_DEFAULT_PORT;
    const rawMulticast =
      typeof answer.values.multicast === 'string' && answer.values.multicast.trim()
        ? answer.values.multicast.trim()
        : KNX_MULTICAST_ADDRESS;

    const clientAddress = normalizeClientAddress(answer.values.clientAddress);
    if (!clientAddress) {
      return {
        kind: 'error',
        errorCode: 'refused',
        hintKey: 'knx.invalid_client_address_hint',
        detail: null,
        step: interfaceFormStep({ host: rawHost, mode }),
        state,
      };
    }

    if (explicitPort !== KNX_DEFAULT_PORT || rawMulticast !== KNX_MULTICAST_ADDRESS) {
      return {
        kind: 'error',
        errorCode: 'refused',
        hintKey: 'knx.unsupported_port_hint',
        detail: null,
        step: interfaceFormStep({ host: rawHost, mode, clientAddress }),
        state,
      };
    }

    if (mode === 'routing') {
      if (rawHost) {
        const parsed = parseHostAndPort(rawHost);
        return resolveAndProbeInterface(ctx, transport, {
          host: parsed.host,
          port: parsed.port,
          mode: 'routing',
          multicast: KNX_MULTICAST_ADDRESS,
          clientAddress,
          retryStep: true,
        });
      }
      const iface: ResolvedInterface = {
        key: `knx:routing:${KNX_MULTICAST_ADDRESS}:${KNX_DEFAULT_PORT}`,
        name: `KNX/IP Routing (${KNX_MULTICAST_ADDRESS})`,
        mode: 'routing',
        host: '',
        port: KNX_DEFAULT_PORT,
        multicastAddress: KNX_MULTICAST_ADDRESS,
        individualAddress: '0.0.0',
        clientAddress,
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
        step: interfaceFormStep({ mode, clientAddress }),
        state,
      };
    }

    const parsed = parseHostAndPort(rawHost);
    return resolveAndProbeInterface(ctx, transport, {
      host: parsed.host,
      port: parsed.port,
      mode,
      multicast: KNX_MULTICAST_ADDRESS,
      clientAddress,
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
      clientAddress: state.iface.clientAddress,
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
