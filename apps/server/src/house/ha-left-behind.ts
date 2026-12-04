/**
 * Home Assistant readings a move left behind: when a device moves to a native integration, its capabilities the native
 * device has no place for are removed from House, while Home Assistant still has their entities. The move's saved
 * “before” rows say which they were. Until the owner drops them they still count as needing Home Assistant, and the
 * inventory doesn't call their device moved.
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
    .select({ rollbackSnapshot: houseMoves.rollbackSnapshot })
    .from(houseMoves)
    .where(
      and(
        eq(houseMoves.houseId, houseId),
        eq(houseMoves.haSourceId, sourceId),
        inArray(houseMoves.state, [...DONE_MOVE_STATES]),
      ),
    );
  const candidates: (HaEntityLeftBehind & { capabilityId: string })[] = [];
  for (const move of moves) {
    for (const d of move.rollbackSnapshot?.devices ?? []) {
      for (const c of d.capabilities) {
        if (!c.entityId || c.sourceId !== sourceId) continue;
        candidates.push({
          capabilityId: c.id,
          entityId: c.entityId,
          key: haInventoryKey(c.deviceExternalId ?? d.deviceExternalId, c.entityId),
          name: d.name,
          deviceId: d.deviceId,
          roomId: null,
        });
      }
    }
  }
  if (candidates.length === 0) return [];
  const [stillThere, devices] = await Promise.all([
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
 * Inventory device keys whose move left readings behind that the owner hasn't dropped: the inventory doesn't call them
 * moved, whatever else of them moved.
 */
export function partlyMovedKeys(
  leftBehind: readonly HaEntityLeftBehind[],
  decisions: readonly { itemKind: string; itemKey: string; decision: string }[],
): Set<string> {
  const dropped = new Set(
    decisions.filter((d) => d.itemKind === 'device' && d.decision === 'drop').map((d) => d.itemKey),
  );
  return new Set(leftBehind.map((e) => e.key).filter((k) => !dropped.has(k)));
}
