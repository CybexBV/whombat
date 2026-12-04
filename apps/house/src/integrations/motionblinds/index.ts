// Motion Blinds native integration (Coulisse Motion Wi-Fi bridges and compatible brands speaking the documented
// local UDP API: commands on UDP 32100, multicast reports and heartbeats on 238.0.0.18:32101).
import { type AnyIntegration, defineIntegration } from '../integration.js';
import { discoverMotionGateways } from './client.js';
import { type MotionInstanceOptions, startMotionBlindsInstance } from './instance.js';
import {
  MOTIONBLINDS_COMMAND_PORT,
  MOTIONBLINDS_MULTICAST_GROUP,
  MOTIONBLINDS_MULTICAST_PORT,
} from './protocol.js';
import {
  beginMotionBlindsSetup,
  continueMotionBlindsSetup,
  MOTIONBLINDS_TEXT_KEYS,
  type MotionBlindsConfig,
  MotionBlindsConfigSchema,
  type SetupTimingOptions,
} from './setup.js';
import { nodeUdpTransport, type UdpTransport } from './transport.js';

export interface MotionBlindsIntegrationOptions {
  transport?: UdpTransport;
  discoveryWaitMs?: number;
  discoveryRepeatMs?: number;
  setupTiming?: SetupTimingOptions;
  instance?: MotionInstanceOptions;
}

/**
 * Creates the Motion Blinds integration definition. Tests pass an in-memory `UdpTransport` and short timings so
 * recorded-reply tests run deterministically without opening real sockets.
 */
export function createMotionBlindsIntegration(opts: MotionBlindsIntegrationOptions = {}): AnyIntegration {
  const transport = opts.transport ?? nodeUdpTransport;

  return defineIntegration<MotionBlindsConfig>({
    id: 'motionblinds',
    configVersion: 1,
    sharing: 'shared',
    network: {
      udpListen: [{ port: MOTIONBLINDS_MULTICAST_PORT, multicast: MOTIONBLINDS_MULTICAST_GROUP }],
      homePorts: [MOTIONBLINDS_COMMAND_PORT],
    },
    configSchema: MotionBlindsConfigSchema,
    async discover(ctx) {
      const gateways = await discoverMotionGateways(ctx, transport, {
        waitMs: opts.discoveryWaitMs,
        repeatMs: opts.discoveryRepeatMs,
      });
      return gateways.map((gw) => ({
        integration: 'motionblinds',
        key: gw.mac,
        name: gw.name,
        model: gw.model,
        host: gw.host,
        port: gw.port,
        alreadySetUp: false,
      }));
    },
    beginSetup(ctx, from) {
      return beginMotionBlindsSetup(ctx, transport, from, opts.setupTiming);
    },
    continueSetup(ctx, state, answer) {
      return continueMotionBlindsSetup(ctx, transport, state, answer, opts.setupTiming);
    },
    start(ctx, config, events) {
      return startMotionBlindsInstance(ctx, config, events, transport, opts.instance);
    },
    textKeys: MOTIONBLINDS_TEXT_KEYS,
  });
}

export const motionblinds: AnyIntegration = createMotionBlindsIntegration();
