// HomeWizard Energy native integration: P1 Meter, 1- and 3-phase kWh meters, Energy Socket, Watermeter, and Plug-In
// Battery. Supports local API v2 (HTTPS + WebSocket push, verified against HomeWizard's CA) and API v1 (HTTP polling).
import { type AnyIntegration, defineIntegration, type IntegrationDefinition } from '../integration.js';
import { DEFAULT_V1_PORT, DEFAULT_V2_PORT } from './client.js';
import { discoverHomeWizard, MDNS_V1_SERVICE, MDNS_V2_SERVICE } from './discovery.js';
import { startHomeWizardInstance } from './instance.js';
import {
  beginHomeWizardSetup,
  continueHomeWizardSetup,
  defaultUserNameGenerator,
  HOMEWIZARD_TEXT_KEYS,
  type HomeWizardConfig,
  HomeWizardConfigSchema,
  type UserNameGenerator,
} from './setup.js';
import { defaultHomeWizardTransport, type HomeWizardTransport } from './transport.js';

export interface HomeWizardIntegrationDeps {
  transport?: HomeWizardTransport;
  makeUserName?: UserNameGenerator;
}

/** Builds the HomeWizard Energy integration definition (customizable transport/userName for recorded-reply tests). */
export function createHomeWizardIntegration(
  deps: HomeWizardIntegrationDeps = {},
): IntegrationDefinition<HomeWizardConfig> {
  const transport = deps.transport ?? defaultHomeWizardTransport;
  const makeUserName = deps.makeUserName ?? defaultUserNameGenerator;

  return {
    id: 'homewizard',
    configVersion: 1,
    sharing: 'shared',
    network: {
      mdns: [MDNS_V1_SERVICE, MDNS_V2_SERVICE],
      homePorts: [DEFAULT_V1_PORT, DEFAULT_V2_PORT],
    },
    configSchema: HomeWizardConfigSchema,
    discover: (ctx) => discoverHomeWizard(ctx),
    beginSetup: (ctx, from) => beginHomeWizardSetup(ctx, from, transport, makeUserName),
    continueSetup: (ctx, state, answer) =>
      continueHomeWizardSetup(ctx, state, answer, transport, makeUserName),
    start: (ctx, config, events) => startHomeWizardInstance(ctx, config, events, transport),
    textKeys: HOMEWIZARD_TEXT_KEYS,
  };
}

export const homewizard: AnyIntegration = defineIntegration(createHomeWizardIntegration());
