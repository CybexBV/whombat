/**
 * A native device that moved as several House devices (Home Assistant's KNX entities of one thermostat, say): one row
 * keeps the native key, each other one is a part holding some of its capabilities. The native integration reports the
 * device whole; the sync splits it back first, so each part keeps what it holds and nothing gathers onto one row.
 */
import { isNativePart } from '@whombat/core';
import type { houseCapabilities, houseDevices } from '../db/schema/index';
import type { DiscoveredCapability, DiscoveredDevice, EngineDiscovery } from './engine';

type DeviceRow = Pick<typeof houseDevices.$inferSelect, 'id' | 'externalId' | 'deviceExternalId' | 'goneAt'>;
type CapabilityRow = Pick<typeof houseCapabilities.$inferSelect, 'deviceId' | 'externalId'>;

export function splitNativeParts(
  discovery: EngineDiscovery,
  devices: readonly DeviceRow[],
  capabilities: readonly CapabilityRow[],
): EngineDiscovery {
  const parts = devices.filter((d) => d.goneAt === null && isNativePart(d));
  if (parts.length === 0) return discovery;
  const partExtById = new Map(parts.map((p) => [p.id, p.externalId]));
  const partOfCap = new Map<string, string>();
  for (const c of capabilities) {
    const part = partExtById.get(c.deviceId);
    if (part) partOfCap.set(c.externalId, part);
  }
  const partsOfDevice = new Map<string, Set<string>>();
  for (const p of parts) {
    const key = p.deviceExternalId as string;
    partsOfDevice.set(key, (partsOfDevice.get(key) ?? new Set()).add(p.externalId));
  }

  const out: DiscoveredDevice[] = [];
  for (const dev of discovery.devices) {
    const mine = partsOfDevice.get(dev.externalId);
    if (!mine) {
      out.push(dev);
      continue;
    }
    const kept: DiscoveredCapability[] = [];
    const held = new Map<string, DiscoveredCapability[]>();
    for (const cap of dev.capabilities) {
      const part = partOfCap.get(cap.externalId);
      if (part && mine.has(part)) held.set(part, [...(held.get(part) ?? []), cap]);
      else kept.push(cap);
    }
    out.push({ ...dev, capabilities: kept });
    // A part whose capabilities the device no longer reports isn't listed: it goes missing like any device.
    for (const [externalId, caps] of held) out.push({ ...dev, externalId, capabilities: caps });
  }
  return { ...discovery, devices: out };
}
