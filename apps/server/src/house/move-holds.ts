/**
 * What the moves allow when a device or a whole native integration is removed from House: never while an unfinished
 * move needs it, and a moved native device only whole, with its parts. After a confirmed move the bridge's hidden rows
 * go with it, so Home Assistant's copy shows in House again.
 */
import { isNativePart } from '@whombat/core';
import { and, eq, inArray, isNotNull, isNull, ne, or } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { houseBridgeHidden, houseDevices, houseMoves } from '../db/schema/index';
import { ApiError } from '../lib/errors';
import { ACTIVE_MOVE_STATES } from './commands-moving';

type DeviceRow = typeof houseDevices.$inferSelect;

type RemovedRow = Pick<
  DeviceRow,
  'id' | 'sourceId' | 'externalId' | 'deviceExternalId' | 'originHaEntityIds' | 'originHaExternalId'
>;

/**
 * Removing a device from House, as the moves allow it. Never while an unfinished move holds it or moves onto it: Move
 * back would need it. After a confirmed move it may go, and the bridge's hidden rows for it go with it in the same
 * commit (`dropHidden` in the removing transaction), so Home Assistant's copy shows in House again.
 *
 * A native device that moved as several House devices goes whole: removing the device under the native key removes its
 * parts too (`alsoRemove`), and a part goes alone only once that device is no longer a moved one (removed, or back as
 * the native integration's own copy), so no part is ever left that nothing can remove.
 */
export async function moveHoldOnRemoval(
  db: Db | Tx,
  houseId: string,
  dev: RemovedRow,
): Promise<{ alsoRemove: string[]; dropHidden: (tx: Tx) => Promise<void> }> {
  const part = isNativePart(dev);
  if (part) {
    const [main] = await db
      .select({ id: houseDevices.id, name: houseDevices.name })
      .from(houseDevices)
      .where(
        and(
          eq(houseDevices.houseId, houseId),
          eq(houseDevices.sourceId, dev.sourceId),
          eq(houseDevices.externalId, dev.deviceExternalId ?? ''),
          isNotNull(houseDevices.originHaSourceId),
        ),
      );
    if (main)
      throw moveError(
        'conflict',
        'device_is_part',
        `This is part of ${main.name}: remove that device instead.`,
        {
          deviceId: main.id,
          deviceName: main.name,
        },
      );
  }
  const parts: RemovedRow[] = part
    ? []
    : (
        await db
          .select({
            id: houseDevices.id,
            sourceId: houseDevices.sourceId,
            externalId: houseDevices.externalId,
            deviceExternalId: houseDevices.deviceExternalId,
            originHaEntityIds: houseDevices.originHaEntityIds,
            originHaExternalId: houseDevices.originHaExternalId,
          })
          .from(houseDevices)
          .where(
            and(
              eq(houseDevices.houseId, houseId),
              eq(houseDevices.sourceId, dev.sourceId),
              eq(houseDevices.deviceExternalId, dev.externalId),
              ne(houseDevices.id, dev.id),
            ),
          )
      ).filter(isNativePart);
  const rows = [dev, ...parts];
  const rowIds = new Set(rows.map((r) => r.id));
  const moves = await db
    .select({
      id: houseMoves.id,
      state: houseMoves.state,
      deviceIds: houseMoves.deviceIds,
      nativeSourceId: houseMoves.nativeSourceId,
      plan: houseMoves.plan,
    })
    .from(houseMoves)
    .where(
      and(eq(houseMoves.houseId, houseId), inArray(houseMoves.state, [...ACTIVE_MOVE_STATES, 'confirmed'])),
    );
  const holds = (m: (typeof moves)[number]) =>
    m.deviceIds.some((id) => rowIds.has(id)) ||
    (m.nativeSourceId === dev.sourceId && m.plan.some((p) => p.nativeDeviceKey === dev.externalId));
  const unfinished = moves.find((m) => m.state !== 'confirmed' && holds(m));
  if (unfinished)
    throw moveError(
      'conflict',
      'move_in_progress',
      'This device is being moved: finish or move back first.',
      {
        moveId: unfinished.id,
      },
    );
  const confirmed = moves
    .filter((m) => m.state === 'confirmed' && m.deviceIds.some((id) => rowIds.has(id)))
    .map((m) => m.id);
  const mine = rows.flatMap((r) => {
    const entityIds = (r.originHaEntityIds ?? []).map((e) => e.toLowerCase());
    return [
      ...(entityIds.length ? [inArray(houseBridgeHidden.haEntityId, entityIds)] : []),
      ...(r.originHaExternalId
        ? [
            and(
              isNull(houseBridgeHidden.haEntityId),
              eq(houseBridgeHidden.haExternalId, r.originHaExternalId),
            ),
          ]
        : []),
    ];
  });
  return {
    alsoRemove: parts.map((p) => p.id),
    dropHidden: async (tx) => {
      if (confirmed.length === 0 || mine.length === 0) return;
      await tx
        .delete(houseBridgeHidden)
        .where(and(inArray(houseBridgeHidden.moveId, confirmed), or(...mine)));
    },
  };
}

/**
 * Removing a whole native integration, as the moves allow it: never while an unfinished move moves onto it (its devices
 * would go with it, and Move back would need them). The hidden rows of confirmed moves onto it go in the same commit
 * (`dropHidden` in the removing transaction), so Home Assistant's copies show in House again.
 */
export async function moveHoldOnSources(
  db: Db | Tx,
  houseId: string,
  sourceIds: readonly string[],
): Promise<{ dropHidden: (tx: Tx) => Promise<void> }> {
  const moves = sourceIds.length
    ? await db
        .select({ id: houseMoves.id, state: houseMoves.state })
        .from(houseMoves)
        .where(
          and(
            eq(houseMoves.houseId, houseId),
            inArray(houseMoves.nativeSourceId, [...sourceIds]),
            inArray(houseMoves.state, [...ACTIVE_MOVE_STATES, 'confirmed']),
          ),
        )
    : [];
  const unfinished = moves.find((m) => m.state !== 'confirmed');
  if (unfinished)
    throw moveError(
      'conflict',
      'move_in_progress',
      'A device is being moved onto this: finish or move back first.',
      {
        moveId: unfinished.id,
      },
    );
  const confirmed = moves.map((m) => m.id);
  return {
    dropHidden: async (tx) => {
      if (confirmed.length)
        await tx.delete(houseBridgeHidden).where(inArray(houseBridgeHidden.moveId, confirmed));
    },
  };
}

function moveError(
  http: 'conflict' | 'bad_request' | 'not_found',
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): ApiError {
  return new ApiError(http, message, { details: { code, ...extra } });
}
