// DoorBird IP video door stations (local LAN-2-LAN HTTP API): discovery via `_axis-video._tcp` mDNS
// and UDP 6524/35344 broadcasts, credential setup verified against `info.cgi`, HTTP favorite callback
// push with `monitor.cgi` fallback, camera stills, pulse door relays, and IR light control.
import { type AnyIntegration, defineIntegration } from '../integration.js';
import { type DiscoverOptions, discoverDoorBirds } from './discovery.js';
import { type DoorBirdRuntimeDeps, removeDoorBird, startDoorBird } from './instance.js';
import { beginDoorBirdSetup, continueDoorBirdSetup, DOORBIRD_TEXT_KEYS, type SetupOptions } from './setup.js';
import { DOORBIRD_MDNS_SERVICE, DOORBIRD_UDP_PORTS, DoorBirdConfigSchema } from './types.js';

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
      udpListen: DOORBIRD_UDP_PORTS.map((port) => ({ port })),
      homePorts: [80, 443],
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
