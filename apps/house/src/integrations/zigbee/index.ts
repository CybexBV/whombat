// Native Zigbee integration (`zigbee`) for Whombat House using zigbee-herdsman and zigbee-herdsman-converters.
import { defineIntegration } from '../integration.js';
import { discoverZigbeeCoordinators, ZIGBEE_HOME_PORTS, ZIGBEE_MDNS_SERVICES } from './hardware.js';
import { startZigbeeInstance } from './instance.js';
import { beginZigbeeSetup, continueZigbeeSetup, ZIGBEE_TEXT_KEYS } from './setup.js';
import { type ZigbeeConfig, zigbeeConfigSchema } from './types.js';

export const zigbee = defineIntegration<ZigbeeConfig>({
  id: 'zigbee',
  configVersion: 1,
  sharing: 'takeover',
  single: true,
  network: {
    mdns: [...ZIGBEE_MDNS_SERVICES],
    homePorts: [...ZIGBEE_HOME_PORTS],
    serial: true,
  },
  configSchema: zigbeeConfigSchema,
  discover: discoverZigbeeCoordinators,
  beginSetup: beginZigbeeSetup,
  continueSetup: (ctx, state, answer) => continueZigbeeSetup(ctx, state, answer),
  start: (ctx, config, events) => startZigbeeInstance(ctx, config, events),
  textKeys: ZIGBEE_TEXT_KEYS,
});
