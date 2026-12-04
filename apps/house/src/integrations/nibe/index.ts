// Native Nibe heat pump integration: NibeGW over UDP (F-series) and Modbus TCP (S-series and SMO S40).
import { defineIntegration, type IntegrationDefinition } from '../integration.js';
import { type NibeRuntimeDeps, startNibeInstance } from './instance.js';
import {
  MODBUS_DEFAULT_PORT,
  NIBEGW_DEFAULT_LISTEN_PORT,
  NIBEGW_DEFAULT_READ_PORT,
  NIBEGW_DEFAULT_WRITE_PORT,
  NibeConfig,
} from './schema.js';
import {
  beginNibeSetup,
  continueNibeSetup,
  discoverNibe,
  NIBE_TEXT_KEYS,
  type NibeSetupDeps,
} from './setup.js';

export type NibeIntegrationDeps = NibeSetupDeps & NibeRuntimeDeps;

/** Creates the typed Nibe integration definition with optional injectable transports for tests. */
export function createNibeIntegration(deps: NibeIntegrationDeps = {}): IntegrationDefinition<NibeConfig> {
  const activeNibeGw = new Set<symbol>();
  const setupDeps: NibeSetupDeps = {
    ...deps,
    hasActiveNibeGw: deps.hasActiveNibeGw ?? (() => activeNibeGw.size > 0),
  };
  const runtimeDeps: NibeRuntimeDeps = {
    ...deps,
    registerActiveNibeGw:
      deps.registerActiveNibeGw ??
      (() => {
        const token = Symbol('nibegw');
        activeNibeGw.add(token);
        return () => {
          activeNibeGw.delete(token);
        };
      }),
  };

  return {
    id: 'nibe',
    configVersion: 1,
    // NibeGW forwards pump frames to a single controller address, so the integration moves whole.
    sharing: 'takeover',
    network: {
      mdns: ['_esphomelib._tcp', '_modbus._tcp'],
      udpListen: [{ port: NIBEGW_DEFAULT_LISTEN_PORT }],
      // 502: S-series Modbus TCP; 9999/10000: NibeGW read and write ports.
      homePorts: [MODBUS_DEFAULT_PORT, NIBEGW_DEFAULT_READ_PORT, NIBEGW_DEFAULT_WRITE_PORT],
    },
    configSchema: NibeConfig,
    discover: (ctx) => discoverNibe(ctx, setupDeps),
    beginSetup: (ctx, from) => beginNibeSetup(ctx, from),
    continueSetup: (ctx, state, answer) => continueNibeSetup(ctx, state, answer, setupDeps),
    start: (ctx, config, events) => startNibeInstance(ctx, config, events, runtimeDeps),
    textKeys: NIBE_TEXT_KEYS,
  };
}

export const nibe = defineIntegration(createNibeIntegration());
