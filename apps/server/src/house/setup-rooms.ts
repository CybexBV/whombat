/**
 * The floors and rooms a new house starts with (`house.setup`): one group per discovered floor, a fallback group for
 * rooms without one, Technical and Unplaced, and one room per discovered area. A native integration's room with the
 * same name on the same floor as a catalog room (such as Home Assistant's) becomes that room, so setup matches the
 * merged preview.
 */
import { HOUSE_TECHNICAL_GROUP_NAME, newId } from '@whombat/core';
import type { Tx } from '../db/client';
import { houseGroups, houseRooms } from '../db/schema/index';
import { INSERT_CHUNK_SIZE, insertChunked } from './commands-sync';
import type { DiscoveredGroup, EngineDiscovery } from './engine';

export interface SetupRoomsSource {
  engine: string;
  discovery: Pick<EngineDiscovery, 'groups' | 'rooms'>;
}

/** A room name as people read it: case, outer spaces and repeated spaces don't make two rooms. */
export function foldRoomName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Inserts the new house's groups and rooms and returns each discovered area's room. Catalog sources go first so a
 * merged room keeps the catalog area's `externalAreaId`, which later Home Assistant syncs look rooms up by.
 */
export async function seedSetupGroupsAndRooms(
  tx: Tx,
  input: { houseId: string; sources: readonly SetupRoomsSource[]; now: Date },
): Promise<Map<string, { id: string; name: string }>> {
  const { houseId, now } = input;
  const orderedSources = [
    ...input.sources.filter((s) => s.engine !== 'native'),
    ...input.sources.filter((s) => s.engine === 'native'),
  ];
  const floorGroupByExt = new Map<string, string>();
  const roomByAreaId = new Map<string, { id: string; name: string }>();
  let groupPos = 0;

  const allFloors: DiscoveredGroup[] = [];
  const seenFloors = new Set<string>();
  for (const src of orderedSources) {
    for (const f of src.discovery.groups) {
      if (!seenFloors.has(f.externalFloorId)) {
        seenFloors.add(f.externalFloorId);
        allFloors.push(f);
      }
    }
  }

  const groupValues: (typeof houseGroups.$inferInsert)[] = [];
  for (const f of allFloors) {
    const gid = newId('houseGroup');
    floorGroupByExt.set(f.externalFloorId, gid);
    groupValues.push({
      id: gid,
      houseId,
      name: f.name,
      kind: 'rooms',
      position: groupPos++,
      externalFloorId: f.externalFloorId,
      createdAt: now,
      updatedAt: now,
    });
  }

  // Fallback rooms group when areas have no floor or when no floors exist.
  let fallbackGroupId: string | null = null;
  const needsFallback =
    allFloors.length === 0 ||
    orderedSources.some((src) =>
      src.discovery.rooms.some((r) => !r.externalFloorId || !floorGroupByExt.has(r.externalFloorId)),
    );
  if (needsFallback) {
    fallbackGroupId = newId('houseGroup');
    groupValues.push({
      id: fallbackGroupId,
      houseId,
      name: allFloors.length === 0 ? 'Rooms' : 'Other rooms',
      kind: 'rooms',
      position: groupPos++,
      externalFloorId: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  // Technical and Unplaced are the only non-room groups.
  groupValues.push(
    {
      id: newId('houseGroup'),
      houseId,
      name: HOUSE_TECHNICAL_GROUP_NAME,
      kind: 'technical',
      position: groupPos++,
      externalFloorId: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: newId('houseGroup'),
      houseId,
      name: 'Unplaced',
      kind: 'unplaced',
      position: groupPos++,
      externalFloorId: null,
      createdAt: now,
      updatedAt: now,
    },
  );
  await tx.insert(houseGroups).values(groupValues);

  // Insert rooms from discovered areas in one batch, merging same-named rooms on the same floor so setup matches
  // the deduplicated preview.
  let roomPos = 0;
  const firstFloorGroupId = [...floorGroupByExt.values()][0];
  const roomValues: (typeof houseRooms.$inferInsert)[] = [];
  const roomByGroupAndName = new Map<string, { id: string; name: string }>();
  for (const src of orderedSources) {
    for (const r of src.discovery.rooms) {
      if (roomByAreaId.has(r.externalAreaId)) continue;
      const groupId =
        (r.externalFloorId ? floorGroupByExt.get(r.externalFloorId) : null) ??
        fallbackGroupId ??
        firstFloorGroupId;
      if (!groupId) continue;
      const folded = foldRoomName(r.name);
      const nameKey = `${groupId}\u0000${folded}`;
      const existingRoom = folded ? roomByGroupAndName.get(nameKey) : undefined;
      if (existingRoom) {
        roomByAreaId.set(r.externalAreaId, existingRoom);
        continue;
      }
      const roomId = newId('houseRoom');
      const entry = { id: roomId, name: r.name };
      roomByAreaId.set(r.externalAreaId, entry);
      if (folded) roomByGroupAndName.set(nameKey, entry);
      roomValues.push({
        id: roomId,
        houseId,
        groupId,
        name: r.name,
        icon: r.icon,
        position: roomPos++,
        externalAreaId: r.externalAreaId,
        createdAt: now,
        updatedAt: now,
      });
    }
  }
  if (roomValues.length > 0) {
    await insertChunked(roomValues, INSERT_CHUNK_SIZE, (chunk) => tx.insert(houseRooms).values(chunk));
  }
  return roomByAreaId;
}
