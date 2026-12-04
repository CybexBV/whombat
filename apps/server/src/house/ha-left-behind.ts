/**
 * Home Assistant readings a move left behind: when a device moves to a native integration, its capabilities the native
 * device has no place for are removed from House, while Home Assistant still has their entities. The move's plan names
 * them (`unmatchedHaCapabilities`), and keeps them after the move is confirmed. Until the owner drops them they still
 * count as needing Home Assistant, and the inventory doesn't call their device moved.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { houseCapabilities, houseDevices, houseMoves } from '../db/schema/index';

/** Moves that went through: their devices left Home Assistant. */
const DONE_MOVE_STATES = ['switched', 'checked', 'confirmed'] as const;

export interface HaEntityLeftBehind {
  entityId: string;
  /** Its inventory key: `dev:<Home Assistant device id>`, or `ent:<entity id>` for one without a device. */
  key: string;
  /** The moved device's name now (or as it was, when it is gone). */
  name: string;
  /** The moved device, when it is still in House. */
  deviceId: string | null;
  roomId: string | null;
}

/** The inventory key of a Home Assistant entity: its device's, or its own when it has no device. */
export const haInventoryKey = (haDeviceId: string | null | undefined, entityId: string): string =>
  haDeviceId ? `dev:${haDeviceId}` : `ent:${entityId}`;

export async function haEntitiesLeftBehind(
  db: Db | Tx,
  houseId: string,
  sourceId: string,
): Promise<HaEntityLeftBehind[]> {
  const moves = await db
    .select({ plan: houseMoves.plan })
    .from(houseMoves)
    .where(
      and(
        eq(houseMoves.houseId, houseId),
        eq(houseMoves.haSourceId, sourceId),
        inArray(houseMoves.state, [...DONE_MOVE_STATES]),
      ),
    );
  const candidates: (HaEntityLeftBehind & { capabilityId: string })[] = [];
  const seen = new Set<string>();
  for (const move of moves) {
    for (const d of move.plan ?? []) {
      for (const c of d.unmatchedHaCapabilities) {
        if (!c.entityId) continue;
        const eid = c.entityId.toLowerCase();
        if (seen.has(eid)) continue;
        seen.add(eid);
        candidates.push({
          capabilityId: c.capabilityId,
          entityId: c.entityId,
          key: haInventoryKey(d.haDeviceId, c.entityId),
          name: d.deviceName,
          deviceId: d.deviceId,
          roomId: null,
        });
      }
    }
  }
  if (candidates.length === 0) return [];
  const [stillThere, devices] = await Promise.all([
    // A capability still in House still serves its entity (one the switch kept after all).
    db
      .select({ id: houseCapabilities.id })
      .from(houseCapabilities)
      .where(
        and(
          eq(houseCapabilities.houseId, houseId),
          inArray(
            houseCapabilities.id,
            candidates.map((c) => c.capabilityId),
          ),
        ),
      ),
    db
      .select({ id: houseDevices.id, name: houseDevices.name, roomId: houseDevices.roomId })
      .from(houseDevices)
      .where(
        and(
          eq(houseDevices.houseId, houseId),
          inArray(houseDevices.id, [...new Set(candidates.map((c) => c.deviceId as string))]),
        ),
      ),
  ]);
  const kept = new Set(stillThere.map((r) => r.id));
  const deviceById = new Map(devices.map((d) => [d.id, d]));
  const out: HaEntityLeftBehind[] = [];
  for (const c of candidates) {
    if (kept.has(c.capabilityId)) continue;
    const dev = c.deviceId ? deviceById.get(c.deviceId) : undefined;
    out.push({
      entityId: c.entityId,
      key: c.key,
      name: dev?.name ?? c.name,
      deviceId: dev ? dev.id : null,
      roomId: dev?.roomId ?? null,
    });
  }
  return out;
}

/**
 * Inventory device keys whose move left readings behind: the inventory doesn't call them moved until the owner drops
 * the device or its integration (it weighs that decision as it weighs every other).
 */
export function partlyMovedKeys(leftBehind: readonly HaEntityLeftBehind[]): Set<string> {
  return new Set(leftBehind.map((e) => e.key));
}
