/**
 * The appliance's house service marker (`/var/lib/whombat/house-native`), written and removed by the manager
 * (`POST /v1/house/native { enabled }`). The marker means "the house service is wanted": the box runs the house service
 * only while it exists.
 *
 * - On: the first time the owner opens Add a source or begins a native setup (`wantHouseService`), and at every start
 *   and sync while any house has a native source or Apple Home on, whose bridge runs in the house service
 *   (`syncHouseNativeMarker`).
 * - Off: only after an instance removal or Apple Home turned off leaves the house service with no instance, no setup
 *   open and no house with a native source or Apple Home on (`releaseHouseServiceIfUnused`). A sync never turns it
 *   off: a hub set up but not joined yet, a source removed from the house or switched off still need the program
 *   running.
 *
 * The marker lives on the box's root filesystem, which outlasts a reboot, so it is its own memory of "wanted".
 */
import { eq, sql } from 'drizzle-orm';
import { houseSources, houses } from '../db/schema/index';
import { ManagerCallError, type ManagerPort } from '../managed/ports';
import type { Services } from '../services';

const houseManagers = new WeakMap<Services, ManagerPort>();

/** Binds the appliance manager port for updating the house service marker. */
export function useHouseManager(services: Services, manager: ManagerPort): void {
  houseManagers.set(services, manager);
}

async function setMarker(services: Services, enabled: boolean): Promise<boolean> {
  const manager = houseManagers.get(services);
  if (!manager?.houseNative) return false;
  try {
    await manager.houseNative(enabled);
    return true;
  } catch (err) {
    if (err instanceof ManagerCallError && err.status === 404) {
      // An older manager without `/v1/house/native`, or a box without the house service, leaves the marker alone.
      return false;
    }
    services.log.warn(
      { enabled, err: err instanceof Error ? err.message : String(err) },
      'house native marker update failed',
    );
    return false;
  }
}

/** True when a house needs the house service by itself: a native source, or Apple Home on (its bridge runs there). */
export async function anyHouseNeedsIt(services: Services): Promise<boolean> {
  const [native, appleHome] = await Promise.all([
    services.db
      .select({ id: houseSources.id })
      .from(houseSources)
      .where(eq(houseSources.engine, 'native'))
      .limit(1),
    services.db
      .select({ id: houses.id })
      .from(houses)
      .where(sql`${houses.appleHome} ->> 'enabled' = 'true'`)
      .limit(1),
  ]);
  return native.length > 0 || appleHome.length > 0;
}

/** Asks the manager to start the house service: the owner is about to find or set up a native hub. */
export function wantHouseService(services: Services): Promise<boolean> {
  return setMarker(services, true);
}

/** Turns the marker on when any house has a native source or Apple Home on; never turns it off. */
export async function syncHouseNativeMarker(services: Services): Promise<boolean> {
  if (!houseManagers.get(services)?.houseNative) return false;
  if (!(await anyHouseNeedsIt(services))) return false;
  return setMarker(services, true);
}

/**
 * After an instance removal or Apple Home turned off: turns the marker off when nothing uses the house service any more
 * (`inUse`: the instances on its own list and the setups still open) and no house has a native source or Apple Home
 * on. Returns whether it turned the marker off.
 */
export async function releaseHouseServiceIfUnused(services: Services, inUse: number): Promise<boolean> {
  if (inUse > 0) return false;
  if (await anyHouseNeedsIt(services)) return false;
  return setMarker(services, false);
}
