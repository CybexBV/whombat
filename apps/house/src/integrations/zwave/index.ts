// Native Z-Wave integration for the house service (`zwave-js` over TCP loopback bridge or typed host:port).
import { defineIntegration } from '../integration.js';
import { ZWAVE_DEFAULT_TCP_PORTS, ZwaveConfigSchema } from './config.js';
import { startZwaveInstance } from './instance.js';
import { beginZwaveSetup, continueZwaveSetup, discoverZwave, ZWAVE_TEXT_KEYS } from './setup.js';

export const zwave = defineIntegration({
  id: 'zwave',
  configVersion: 1,
  sharing: 'takeover',
  single: true,
  network: {
    serial: true,
    homePorts: [...ZWAVE_DEFAULT_TCP_PORTS],
  },
  configSchema: ZwaveConfigSchema,
  discover: discoverZwave,
  beginSetup: beginZwaveSetup,
  continueSetup: continueZwaveSetup,
  start: startZwaveInstance,
  textKeys: ZWAVE_TEXT_KEYS,
});
