// DoorBird IP video door stations (local HTTP LAN-2-LAN API on port 80): observed `_axis-video._tcp`
// mDNS discovery, credential setup verified against `info.cgi`, always-on `monitor.cgi` stream paired
// with slot-safe HTTP favorite callbacks, camera stills, pulse door relay buttons, and IR light button.
import { type AnyIntegration, defineIntegration } from '../integration.js';
import { type DiscoverOptions, discoverDoorBirds } from './discovery.js';
import { type DoorBirdRuntimeDeps, removeDoorBird, startDoorBird } from './instance.js';
import { beginDoorBirdSetup, continueDoorBirdSetup, DOORBIRD_TEXT_KEYS, type SetupOptions } from './setup.js';
import { DOORBIRD_HTTP_PORT, DOORBIRD_MDNS_SERVICE, DoorBirdConfigSchema } from './types.js';

export interface DoorBirdIntegrationDeps extends DoorBirdRuntimeDeps, SetupOptions {
  discover?: DiscoverOptions;
}

export function createDoorBirdIntegration(deps: DoorBirdIntegrationDeps = {}): AnyIntegration {
  return defineIntegration({
    id: 'doorbird',
    configVersion: 1,
    sharing: 'shared',
    network: {
      mdns: [DOORBIRD_MDNS_SERVICE],
      homePorts: [DOORBIRD_HTTP_PORT],
      listenerPorts: 1,
    },
    configSchema: DoorBirdConfigSchema,
    discover: (ctx) => discoverDoorBirds(ctx, deps.discover),
    beginSetup: (ctx, from) => beginDoorBirdSetup(ctx, from),
    continueSetup: (ctx, state, answer) => continueDoorBirdSetup(ctx, state, answer, deps),
    start: (ctx, config, events) => startDoorBird(ctx, config, events, deps),
    remove: (ctx, config) => removeDoorBird(ctx, config),
    textKeys: DOORBIRD_TEXT_KEYS,
  });
}

export const doorbird: AnyIntegration = createDoorBirdIntegration();
