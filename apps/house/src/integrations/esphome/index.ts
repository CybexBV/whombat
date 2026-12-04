// Native ESPHome integration over ESPHome's native API (TCP port 6053, Noise encryption or plaintext).
import { type AnyIntegration, defineIntegration } from '../integration.js';
import { startEsphomeInstance } from './instance.js';
import {
  beginEsphomeSetup,
  continueEsphomeSetup,
  discoverEsphome,
  ESPHOME_DEFAULT_PORT,
  ESPHOME_MDNS_SERVICE,
  ESPHOME_TEXT_KEYS,
  EsphomeConfig,
} from './setup.js';
import { type EsphomeDialer, nodeNetDialer } from './transport.js';

/** Builds the ESPHome integration with an optional socket dialer override for recorded-reply tests. */
export function createEsphomeIntegration(dialer: EsphomeDialer = nodeNetDialer): AnyIntegration {
  return defineIntegration<EsphomeConfig>({
    id: 'esphome',
    configVersion: 1,
    sharing: 'shared',
    network: {
      mdns: [ESPHOME_MDNS_SERVICE],
      homePorts: [ESPHOME_DEFAULT_PORT],
    },
    configSchema: EsphomeConfig,
    discover: (ctx) => discoverEsphome(ctx),
    beginSetup: (ctx, from) => beginEsphomeSetup(ctx, from, dialer),
    continueSetup: (ctx, state, answer) => continueEsphomeSetup(ctx, state, answer, dialer),
    start: (ctx, config, events) => startEsphomeInstance(ctx, config, events, dialer),
    textKeys: ESPHOME_TEXT_KEYS,
  });
}

export const esphome: AnyIntegration = createEsphomeIntegration();
