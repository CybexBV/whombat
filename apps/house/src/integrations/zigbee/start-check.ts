// What happens before each start of a network coordinator: find it at the address it has now, and make sure the stick
// there holds this Whombat's network. Herdsman forms its own network over a stick that holds another one, and a
// coordinator's address can come to point at another stick when the router hands it out again.
import type { IntegrationContext } from '../integration.js';
import { mdnsFoundKey, normalizeMdnsHostname, preferredMdnsHost, ZIGBEE_MDNS_SERVICES } from './hardware.js';
import { compareStickNetwork, probeZigbeeTcp } from './probe.js';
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
 * A network coordinator found through mDNS keeps its mDNS name when the router gives it another address: look it up
 * by that name (or, before the name is known, by its key) and return the transport with the address it has now and
 * its name, to connect to and store. When it doesn't answer mDNS, the stored transport comes back unchanged.
 */
export async function followCoordinatorAddress(
  ctx: IntegrationContext,
  transport: ZigbeeTcpTransport,
): Promise<ZigbeeTcpTransport> {
  if (!transport.mdnsHost && !transport.mdnsKey) return transport;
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
    seen.find(
      ({ service }) => transport.mdnsHost && normalizeMdnsHostname(service.host) === transport.mdnsHost,
    ) ?? seen.find(({ service }) => transport.mdnsKey && mdnsFoundKey(service) === transport.mdnsKey);
  const host = match ? preferredMdnsHost(match.service) : null;
  if (!match || !host) return transport;
  const mdnsHost = normalizeMdnsHostname(match.service.host);
  if (
    host === transport.host &&
    (!mdnsHost || mdnsHost === transport.mdnsHost) &&
    match.serviceType === transport.mdnsService
  ) {
    return transport;
  }
  return { ...transport, host, ...(mdnsHost ? { mdnsHost } : {}), mdnsService: match.serviceType };
}

/**
 * Asks the stick at `address` which network it holds, as setup does, and throws `StickNetworkRefusedError` when it
 * holds another network or can't say. Only the first start after the person agreed in setup to replace the stick's
 * network may go ahead regardless.
 */
export async function checkStickNetwork(
  ctx: IntegrationContext,
  config: ZigbeeConfig,
  address: { host: string; port: number },
  probe: ZigbeeRuntimeDeps['probeTcp'] = probeZigbeeTcp,
): Promise<void> {
  const check = await probe(address.host, address.port, {
    adapter: config.adapter,
    timeoutMs: START_PROBE_TIMEOUT_MS,
    signal: ctx.signal,
  });
  const held = compareStickNetwork(check, config.network, config.adapter);
  if (held === 'same' || held === 'empty' || config.replaceStickNetwork) return;
  throw new StickNetworkRefusedError(held);
}
