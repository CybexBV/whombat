/**
 * Synchronizes the appliance's native House marker (`/var/lib/whombat/house-native`) through the
 * manager (`POST /v1/house/native { enabled }`): set when at least one enabled native house source
 * exists or Apple Home is on (its bridge runs in the house service), cleared when neither is left.
 */
import { and, eq, sql } from 'drizzle-orm';
import { houseSources, houses } from '../db/schema/index';
import { ManagerCallError, type ManagerPort } from '../managed/ports';
import type { Services } from '../services';

const houseManagers = new WeakMap<Services, ManagerPort>();

/** Binds the appliance manager port for updating the native house service marker. */
export function useHouseManager(services: Services, manager: ManagerPort): void {
  houseManagers.set(services, manager);
}

/** Tells the manager whether this box currently has any enabled native House source. */
export async function syncHouseNativeMarker(services: Services): Promise<boolean> {
  const manager = houseManagers.get(services);
  if (!manager?.houseNative) return false;

  const [native, appleHome] = await Promise.all([
    services.db
      .select({ id: houseSources.id })
      .from(houseSources)
      .where(and(eq(houseSources.engine, 'native'), eq(houseSources.enabled, true)))
      .limit(1),
    services.db
      .select({ id: houses.id })
      .from(houses)
      .where(sql`${houses.appleHome} ->> 'enabled' = 'true'`)
      .limit(1),
  ]);
  const enabled = native.length > 0 || appleHome.length > 0;

  try {
    await manager.houseNative(enabled);
    return true;
  } catch (err) {
    if (err instanceof ManagerCallError && err.status === 404) {
      // An older manager without `/v1/house/native` leaves the marker alone.
      return false;
    }
    services.log.warn(
      { enabled, err: err instanceof Error ? err.message : String(err) },
      'house native marker update failed',
    );
    return false;
  }
}
