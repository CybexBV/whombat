// Native KNX integration over KNX/IP (UDP tunnelling, TCP tunnelling, and UDP multicast routing) with
// ETS Group Address (XML/CSV) and unencrypted `.knxproj` project import.
import type { HouseNativeFound } from '@whombat/core';
import { type AnyIntegration, defineIntegration } from '../integration.js';
import { type DiscoveredKnxInterface, discoverKnxInterfaces } from './client.js';
import { startKnxInstance } from './instance.js';
import { KNX_DEFAULT_PORT, KNX_DISCOVERY_PORT, KNX_MULTICAST_ADDRESS } from './protocol.js';
import {
  beginKnxSetup,
  continueKnxSetup,
  KNX_CONFIG_VERSION,
  KNX_TEXT_KEYS,
  KnxConfigSchema,
} from './setup.js';
import { type KnxTransportFactory, nodeKnxTransport } from './transport.js';

function formatInterfaceModel(iface: DiscoveredKnxInterface): string {
  const kind = iface.supportsRouting ? 'KNX/IP Router' : 'KNX/IP Interface';
  const tags: string[] = [];
  if (iface.secureOnly) {
    tags.push('secure only');
  } else {
    if (iface.supportsTunnelling)
      tags.push(iface.supportsTcpTunnelling ? 'tunnelling (UDP/TCP)' : 'tunnelling');
    if (iface.supportsRouting) tags.push('routing');
    if (iface.secure) tags.push('secure');
  }
  const suffix = tags.length > 0 ? ` · ${tags.join(', ')}` : '';
  return `${kind} · ${iface.individualAddress}${suffix}`.slice(0, 120);
}

/** Creates the KNX integration definition with an injectable transport for recorded-reply tests. */
export function createKnxIntegration(transport: KnxTransportFactory = nodeKnxTransport): AnyIntegration {
  return defineIntegration({
    id: 'knx',
    configVersion: KNX_CONFIG_VERSION,
    sharing: 'shared',
    network: {
      udpListen: [{ port: KNX_DEFAULT_PORT, multicast: KNX_MULTICAST_ADDRESS }, { port: KNX_DISCOVERY_PORT }],
      homePorts: [KNX_DEFAULT_PORT],
    },
    configSchema: KnxConfigSchema,
    async discover(ctx): Promise<HouseNativeFound[]> {
      const found = await discoverKnxInterfaces(ctx, transport);
      return found.map((iface) => ({
        integration: 'knx',
        key: iface.key,
        name: iface.name,
        model: formatInterfaceModel(iface),
        host: iface.host,
        port: iface.port,
        alreadySetUp: false,
      }));
    },
    beginSetup(ctx, from) {
      return beginKnxSetup(ctx, transport, from);
    },
    continueSetup(ctx, state, answer) {
      return continueKnxSetup(ctx, transport, state, answer);
    },
    start(ctx, config, events) {
      return startKnxInstance(ctx, transport, config, events);
    },
    configureConfig(config, patch) {
      if (patch.kind !== 'knx_setpoint_shifts') {
        throw new Error(`Unsupported KNX configuration patch: ${patch.kind}`);
      }
      const byKey = new Map(patch.overrides.map((o) => [o.capabilityKey, o]));
      const appliedKeys = new Set<string>();
      const nextDevices = config.devices.map((dev) => ({
        ...dev,
        capabilities: dev.capabilities.map((cap) => {
          const ov = byKey.get(cap.key);
          if (!ov) return cap;
          if (cap.kind !== 'climate') {
            throw new Error(`Capability ${cap.key} is not a KNX climate thermostat.`);
          }
          if (ov.mode === 'shift' && !cap.addresses.setpointShiftGa) {
            throw new Error(`Climate ${cap.key} has no setpoint shift group address.`);
          }
          if (ov.mode === 'setpoint' && !cap.addresses.setpointGa) {
            throw new Error(`Climate ${cap.key} has no direct setpoint group address.`);
          }
          if (
            (ov.step !== undefined || ov.min !== undefined || ov.max !== undefined) &&
            !cap.addresses.setpointShiftGa
          ) {
            throw new Error(`Climate ${cap.key} does not use a setpoint shift address.`);
          }
          const nextMin = ov.minTemp ?? cap.min ?? undefined;
          const nextMax = ov.maxTemp ?? cap.max ?? undefined;
          if (nextMin !== undefined && nextMax !== undefined && nextMin > nextMax) {
            throw new Error(`Climate ${cap.key} minTemp (${nextMin}) exceeds maxTemp (${nextMax}).`);
          }
          appliedKeys.add(cap.key);
          return {
            ...cap,
            ...(ov.mode !== undefined ? { setpointWriteMode: ov.mode } : {}),
            ...(ov.step !== undefined ? { setpointShiftStep: ov.step } : {}),
            ...(ov.min !== undefined ? { setpointShiftMin: ov.min } : {}),
            ...(ov.max !== undefined ? { setpointShiftMax: ov.max } : {}),
            ...(ov.minTemp !== undefined ? { min: ov.minTemp } : {}),
            ...(ov.maxTemp !== undefined ? { max: ov.maxTemp } : {}),
          };
        }),
      }));
      for (const key of byKey.keys()) {
        if (!appliedKeys.has(key)) {
          throw new Error(`Unknown KNX climate capability: ${key}`);
        }
      }
      return { ...config, devices: nextDevices };
    },
    textKeys: KNX_TEXT_KEYS,
  });
}

export const knx: AnyIntegration = createKnxIntegration();
