// Shelly native integration (Gen1 HTTP/CoIoT + Gen2/Gen3/Gen4 HTTP & WebSocket RPC, local APIs only).
import {
  defineIntegration,
  type InstanceEvents,
  type IntegrationContext,
  type IntegrationInstance,
} from '../integration.js';
import { COIOT_MULTICAST_ADDR, COIOT_PORT } from './coiot.js';
import { discoverShelly } from './discovery.js';
import { startGen1Instance } from './gen1.js';
import { startGen2Instance } from './gen2.js';
import { beginSetup, continueSetup, SHELLY_TEXT_KEYS } from './setup.js';
import { type ShellyConfig, ShellyConfigSchema, type ShellyTransports } from './types.js';

/** Starts a Shelly Gen1 or Gen2/3/4 instance, accepting optional transport overrides for recorded-reply tests. */
export function startShellyInstance(
  ctx: IntegrationContext,
  config: ShellyConfig,
  events: InstanceEvents,
  transports?: ShellyTransports,
): Promise<IntegrationInstance> {
  if (config.generation === 1) {
    return startGen1Instance(ctx, config, events, transports);
  }
  return startGen2Instance(ctx, config, events, transports);
}

export const shelly = defineIntegration<ShellyConfig>({
  id: 'shelly',
  configVersion: 1,
  sharing: 'shared',
  network: {
    mdns: ['_shelly._tcp', '_http._tcp'],
    udpListen: [{ port: COIOT_PORT, multicast: COIOT_MULTICAST_ADDR }],
    homePorts: [80],
    listenerPorts: 1,
  },
  configSchema: ShellyConfigSchema,
  discover: discoverShelly,
  beginSetup,
  continueSetup,
  start(ctx, config, events) {
    return startShellyInstance(ctx, config, events);
  },
  textKeys: SHELLY_TEXT_KEYS,
});

export type { ShellyConfig, ShellyTransports } from './types.js';
export { ShellyConfigSchema } from './types.js';
