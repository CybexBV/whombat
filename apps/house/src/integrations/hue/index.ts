// Philips Hue native integration (CLIP API v2 over local HTTPS + mDNS `_hue._tcp`).
import { type AnyIntegration, defineIntegration, type IntegrationContext } from '../integration.js';
import { type HueInstanceOptions, startHueInstance } from './instance.js';
import {
  beginHueSetup,
  continueHueSetup,
  discoverHueBridges,
  HUE_MDNS_SERVICE_TYPE,
  HUE_TEXT_KEYS,
  type HueSetupOptions,
} from './setup.js';
import { createNodeHueTransportFactory, type HueTransportFactory } from './transport.js';
import { HUE_DEFAULT_PORT, HueConfigSchema } from './types.js';

export interface CreateHueIntegrationOptions {
  /** Override the HTTPS/TLS transport factory (used by recorded-reply tests). */
  transportFactory?: (ctx: IntegrationContext) => HueTransportFactory;
  setup?: HueSetupOptions;
  instance?: HueInstanceOptions;
}

export function createHueIntegration(options: CreateHueIntegrationOptions = {}): AnyIntegration {
  const defaultFactory = createNodeHueTransportFactory();
  const factoryFor = (ctx: IntegrationContext) =>
    options.transportFactory ? options.transportFactory(ctx) : defaultFactory;

  return defineIntegration({
    id: 'hue',
    configVersion: 1,
    sharing: 'shared',
    network: {
      mdns: [HUE_MDNS_SERVICE_TYPE],
      homePorts: [HUE_DEFAULT_PORT],
    },
    configSchema: HueConfigSchema,
    discover: (ctx) => discoverHueBridges(ctx),
    beginSetup: (ctx, from) => beginHueSetup(ctx, from, factoryFor(ctx), options.setup),
    continueSetup: (ctx, state, answer) =>
      continueHueSetup(ctx, state, answer, factoryFor(ctx), options.setup),
    start: (ctx, config, events) => startHueInstance(ctx, config, events, factoryFor(ctx), options.instance),
    textKeys: HUE_TEXT_KEYS,
  });
}

export const hue: AnyIntegration = createHueIntegration();
