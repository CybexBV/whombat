/**
 * What Dusty reads of the house when it writes a house automation (`automation_read`'s `house`): the devices it may
 * name with their real ids, helpers, sequences, scenes, the house's spot and who is home. Without these it would have
 * to guess ids, and the allowlist would refuse the draft.
 */
import type { AgentHouseContext } from '@whombat/core';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { principals } from '../db/schema/index';
import type { Services } from '../services';
import { houseSpotOf, loadHouseAutomationCatalog } from './automations-lookup';

/** The contract's limits: the first ones of each kind when a house has more. */
const MAX_DEVICES = 300;
const MAX_HELPERS = 100;
const MAX_SEQUENCES = 100;
const MAX_SCENES = 100;
const MAX_PEOPLE = 50;

/** The house context for a burrow, or undefined when it has no house. */
export async function houseContextForAgent(
  db: Db,
  services: Services,
  burrowId: string,
): Promise<AgentHouseContext | undefined> {
  const catalog = await loadHouseAutomationCatalog(db, services, burrowId);
  if (!catalog) return undefined;

  const devices = new Map<string, AgentHouseContext['devices'][number]>();
  for (const cap of catalog.capabilities.values()) {
    const info = cap.info;
    let device = devices.get(info.deviceId);
    if (!device) {
      if (devices.size >= MAX_DEVICES) continue;
      device = {
        deviceId: info.deviceId,
        name: info.deviceName,
        roomName: info.roomName ?? null,
        engine: info.engine,
        deviceClass: info.deviceClass,
        capabilities: [],
      };
      devices.set(info.deviceId, device);
    }
    device.capabilities.push({
      capabilityId: info.capabilityId,
      name: info.capabilityName,
      kind: info.kind,
      readOnly: info.readOnly,
    });
  }

  const people = await db
    .select({ id: principals.id, name: principals.name })
    .from(principals)
    .where(
      and(
        eq(principals.burrowId, burrowId),
        eq(principals.kind, 'person'),
        isNull(principals.system),
        isNull(principals.memberRemovedAt),
      ),
    )
    .orderBy(asc(principals.position), asc(principals.createdAt))
    .limit(MAX_PEOPLE);

  return {
    devices: [...devices.values()],
    helpers: [...catalog.helpers.values()].slice(0, MAX_HELPERS),
    sequences: [...catalog.sequences.values()].slice(0, MAX_SEQUENCES),
    scenes: [...catalog.scenes.entries()].slice(0, MAX_SCENES).map(([id, s]) => ({ id, name: s.name })),
    spot: await houseSpotOf(db, burrowId),
    people: people.map((p) => ({
      principalId: p.id,
      name: p.name,
      state: catalog.presence[p.id] ?? 'unknown',
    })),
  };
}
