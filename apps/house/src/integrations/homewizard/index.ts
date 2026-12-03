// HomeWizard Energy native integration: P1 Meter, 1- and 3-phase kWh meters, Energy Socket, Watermeter, and Plug-In
// Battery. Supports local API v2 (HTTPS + WebSocket push, verified against HomeWizard's CA) and API v1 (HTTP polling).
import { type AnyIntegration, defineIntegration, type IntegrationDefinition } from '../integration.js';
import { DEFAULT_V1_PORT, DEFAULT_V2_PORT } from './client.js';
import { discoverHomeWizard, MDNS_V1_SERVICE, MDNS_V2_SERVICE } from './discovery.js';
import { startHomeWizardInstance } from './instance.js';
import {
  beginHomeWizardSetup,
  continueHomeWizardSetup,
  HOMEWIZARD_TEXT_KEYS,
  type HomeWizardConfig,
  HomeWizardConfigSchema,
  type HomeWizardSetupDeps,
  type PreviousUserNameLookup,
  removeHomeWizard,
} from './setup.js';
import { defaultHomeWizardTransport, type HomeWizardTransport } from './transport.js';

export interface HomeWizardIntegrationDeps {
  transport?: HomeWizardTransport;
  previousUserName?: PreviousUserNameLookup;
}

/** Builds the HomeWizard Energy integration definition (customizable transport for tests). */
export function createHomeWizardIntegration(
  deps: HomeWizardIntegrationDeps = {},
): IntegrationDefinition<HomeWizardConfig> {
  const transport = deps.transport ?? defaultHomeWizardTransport;
  const setupDeps: HomeWizardSetupDeps = {
    transport,
    previousUserName: deps.previousUserName,
  };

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
    beginSetup: (ctx, from) => beginHomeWizardSetup(ctx, from, setupDeps),
    continueSetup: (ctx, state, answer) => continueHomeWizardSetup(ctx, state, answer, setupDeps),
    start: (ctx, config, events) => startHomeWizardInstance(ctx, config, events, transport),
    remove: (ctx, config) => removeHomeWizard(ctx, config, transport),
    textKeys: HOMEWIZARD_TEXT_KEYS,
  };
}

export const homewizard: AnyIntegration = defineIntegration(createHomeWizardIntegration());
