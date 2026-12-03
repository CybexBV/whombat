// Native Sonos integration for Whombat House: local UPnP/SOAP control (port 1400), SSDP household discovery,
// and UPnP GENA event subscriptions with automatic polling fallback. Shared with Home Assistant.
import { defineIntegration } from '../integration.js';
import { startSonosInstance } from './runtime.js';
import {
  beginSonosSetup,
  continueSonosSetup,
  discoverSonos,
  SONOS_TEXT_KEYS,
  type SonosConfig,
  SonosConfigSchema,
} from './setup.js';
import { SONOS_DEFAULT_PORT, SONOS_SSDP_TARGET } from './upnp.js';

export const sonos = defineIntegration<SonosConfig>({
  id: 'sonos',
  configVersion: 1,
  sharing: 'shared',
  network: {
    ssdp: [SONOS_SSDP_TARGET],
    homePorts: [SONOS_DEFAULT_PORT],
    listenerPorts: 1,
  },
  configSchema: SonosConfigSchema,
  discover: discoverSonos,
  beginSetup: beginSonosSetup,
  continueSetup: continueSonosSetup,
  start: (ctx, config, events) => startSonosInstance(ctx, config, events),
  textKeys: SONOS_TEXT_KEYS,
});

export { MEDIA_CAPABILITY_KEY, speakerVolumeKey } from './mapping.js';
export { SONOS_TEXT_KEYS, type SonosConfig, SonosConfigSchema } from './setup.js';
export { SONOS_DEFAULT_PORT, SONOS_SSDP_TARGET } from './upnp.js';
