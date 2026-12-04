// What happens before each start of a network coordinator: find the stick that holds this Whombat's network, at its
// stored address or at the address it answers mDNS with now. Herdsman forms its own network over a stick that holds
// another one, and both an address and an mDNS name can come to belong to another stick (the router hands the
// address out again, or a second coordinator of the same make takes the name after a power cut). So an address is
// used only once the stick there said it holds this network, and a new address is stored only then.
import type { IntegrationContext } from '../integration.js';
import {
  mdnsFoundKey,
  mdnsOwnIdKey,
  normalizeMdnsHostname,
  preferredMdnsHost,
  ZIGBEE_MDNS_SERVICES,
} from './hardware.js';
import { compareStickNetwork, probeZigbeeTcp, ZigbeeProbeError } from './probe.js';
import type { ZigbeeConfig, ZigbeeRuntimeDeps, ZigbeeTransportConfig } from './types.js';

/** How long a network coordinator gets to say which network it holds before each start. */
const START_PROBE_TIMEOUT_MS = 5_000;
/** How long to listen for a network coordinator's mDNS answer before each start. */
const MDNS_FOLLOW_WAIT_MS = 1_500;

export type ZigbeeTcpTransport = Extract<ZigbeeTransportConfig, { kind: 'tcp' }>;

/** The stick at the coordinator's address holds another network, or can't say which: it is never started. */
export class StickNetworkRefusedError extends Error {
  constructor(readonly held: 'other' | 'unknown') {
    super(
      held === 'other'
        ? 'The Zigbee stick at this address holds a different network than this Whombat’s; it was not started.'
        : 'The Zigbee stick at this address could not say which network it holds; it was not started.',
    );
    this.name = 'StickNetworkRefusedError';
  }
}

/**
 * Where the coordinator answers mDNS now, as a candidate to check: matched first by the id in its own mDNS data, then
 * by its stored host name, then by its stored key. Null when it set up from a typed address or doesn't answer.
 */
export async function findCoordinatorByMdns(
  ctx: IntegrationContext,
  transport: ZigbeeTcpTransport,
): Promise<ZigbeeTcpTransport | null> {
  if (!transport.mdnsHost && !transport.mdnsKey) return null;
  const serviceTypes = transport.mdnsService ? [transport.mdnsService] : ZIGBEE_MDNS_SERVICES;
  const answers = await Promise.allSettled(
    serviceTypes.map(async (serviceType) => ({
      serviceType,
      services: await ctx.mdns(serviceType, MDNS_FOLLOW_WAIT_MS),
    })),
  );
  const seen = answers.flatMap((answer) =>
    answer.status === 'fulfilled'
      ? answer.value.services.map((service) => ({ serviceType: answer.value.serviceType, service }))
      : [],
  );
  const match =
    seen.find(({ service }) => transport.mdnsKey && mdnsOwnIdKey(service) === transport.mdnsKey) ??
    seen.find(
      ({ service }) => transport.mdnsHost && normalizeMdnsHostname(service.host) === transport.mdnsHost,
    ) ??
    seen.find(({ service }) => transport.mdnsKey && mdnsFoundKey(service) === transport.mdnsKey);
  const host = match ? preferredMdnsHost(match.service) : null;
  if (!match || !host) return null;
  const mdnsHost = normalizeMdnsHostname(match.service.host);
  return { ...transport, host, ...(mdnsHost ? { mdnsHost } : {}), mdnsService: match.serviceType };
}

type StickAnswer = { held: ReturnType<typeof compareStickNetwork> } | { held: null; error: ZigbeeProbeError };

async function askStick(
  ctx: IntegrationContext,
  config: ZigbeeConfig,
  address: { host: string; port: number },
  probe: NonNullable<ZigbeeRuntimeDeps['probeTcp']>,
): Promise<StickAnswer> {
  try {
    const check = await probe(address.host, address.port, {
      adapter: config.adapter,
      timeoutMs: START_PROBE_TIMEOUT_MS,
      signal: ctx.signal,
    });
    return { held: compareStickNetwork(check, config.network, config.adapter) };
  } catch (err) {
    if (err instanceof ZigbeeProbeError) return { held: null, error: err };
    throw err;
  }
}

function sameTransport(a: ZigbeeTcpTransport, b: ZigbeeTcpTransport): boolean {
  return a.host === b.host && a.mdnsHost === b.mdnsHost && a.mdnsService === b.mdnsService;
}

/**
 * Picks the address to start at and returns its transport (the stored one unchanged, or one to store). The stored
 * address goes when its stick holds this network, holds none (nothing to lose there), or holds another one the
 * person agreed in setup to replace; the address found through mDNS goes only when its stick holds this network.
 * Throws `StickNetworkRefusedError` when neither may be started, or the stored address's `ZigbeeProbeError` when its
 * stick didn't answer and no other address did better.
 */
export async function chooseCoordinatorAddress(
  ctx: IntegrationContext,
  config: ZigbeeConfig & { transport: ZigbeeTcpTransport },
  probe: ZigbeeRuntimeDeps['probeTcp'] = probeZigbeeTcp,
): Promise<ZigbeeTcpTransport> {
  const stored = config.transport;
  const candidate = await findCoordinatorByMdns(ctx, stored);
  const atStored = await askStick(ctx, config, stored, probe);
  if (atStored.held === 'same') {
    // The name answering at this very address is worth keeping with it.
    return candidate && candidate.host === stored.host && !sameTransport(candidate, stored)
      ? candidate
      : stored;
  }
  if (candidate && candidate.host !== stored.host) {
    const atCandidate = await askStick(ctx, config, candidate, probe);
    if (atCandidate.held === 'same') return candidate;
  }
  if (atStored.held === null) throw atStored.error;
  if (atStored.held === 'empty' || config.replaceStickNetwork) return stored;
  throw new StickNetworkRefusedError(atStored.held);
}
