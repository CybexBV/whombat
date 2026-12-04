/**
 * Where brought-over Home Assistant automations meet the rest of Whombat:
 *
 * - **Replacement listeners**: when the owner turns a brought-over automation on or off, the server signs an event
 *   (`house.ha_automation_replacement_on` / `_off`) and, after the commit, tells every registered listener — the
 *   moving flow uses it to offer switching the Home Assistant original off ("the replacement of X is on").
 * - **The runtime**: what actually runs house automations registers itself here and hears about every change to the
 *   brought-over items. Until one is registered, turning a brought-over automation on is refused: the owner must
 *   never switch Home Assistant's original off while nothing runs its replacement.
 * - **The originals' follower**: Home Assistant's own copies of brought-over automations are followed live
 *   (`ha-automations-originals-watch.ts`); the bridge hands it what it sees, and an import or removal asks it to
 *   follow the new set.
 */
import type { Services } from '../services';
import type { HaOriginalSeen } from './ha-automations-originals';

export interface HouseHaReplacementEvent {
  burrowId: string;
  houseId: string;
  sourceId: string;
  /** The Whombat automation (`aut_…`) that replaces the Home Assistant one. */
  whombatId: string;
  haEntityId: string;
  /** Home Assistant's own automation id (its config `id`), when it has one. */
  haSourceId: string | null;
  name: string;
  /** True when the replacement was turned on, false when it was turned off again. */
  on: boolean;
  /** Whether Home Assistant's original was still on when this happened. */
  haStillEnabled: boolean;
  at: string;
}

export type HouseHaReplacementListener = (event: HouseHaReplacementEvent) => void | Promise<void>;

/** What runs house automations: told after each import, toggle or removal of a brought-over item. */
export interface HouseHaAutomationRuntime {
  changed(change: { burrowId: string; houseId: string; whombatIds: readonly string[] }): void | Promise<void>;
}

const listenersByServices = new WeakMap<Services, Set<HouseHaReplacementListener>>();
const runtimeByServices = new WeakMap<Services, HouseHaAutomationRuntime>();

/**
 * Registers a listener for brought-over automations being turned on or off. Returns an unsubscribe function.
 */
export function registerHouseHaReplacementListener(
  services: Services,
  listener: HouseHaReplacementListener,
): () => void {
  let set = listenersByServices.get(services);
  if (!set) {
    set = new Set();
    listenersByServices.set(services, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}

/** Tells every listener; a failing listener never undoes the toggle (the signed event is the record). */
export async function notifyHouseHaReplacement(
  services: Services,
  event: HouseHaReplacementEvent,
): Promise<void> {
  const set = listenersByServices.get(services);
  if (!set || set.size === 0) return;
  for (const fn of [...set]) {
    try {
      await fn(event);
    } catch (err) {
      services.log.warn(
        { whombatId: event.whombatId, err: err instanceof Error ? err.message : String(err) },
        'house replacement listener failed',
      );
    }
  }
}

/** Registers what runs house automations (null removes it). */
export function setHouseHaAutomationRuntime(
  services: Services,
  runtime: HouseHaAutomationRuntime | null,
): void {
  if (runtime === null) runtimeByServices.delete(services);
  else runtimeByServices.set(services, runtime);
}

/** True when something runs brought-over house automations on this box. */
export function houseHaAutomationRuntimeAvailable(services: Services): boolean {
  return runtimeByServices.has(services);
}

/** Tells the runtime which brought-over items changed; its failure is logged, never thrown into the commit. */
export async function notifyHouseHaAutomationRuntime(
  services: Services,
  change: { burrowId: string; houseId: string; whombatIds: readonly string[] },
): Promise<void> {
  const runtime = runtimeByServices.get(services);
  if (!runtime || change.whombatIds.length === 0) return;
  try {
    await runtime.changed(change);
  } catch (err) {
    services.log.warn(
      { houseId: change.houseId, err: err instanceof Error ? err.message : String(err) },
      'house automation runtime refused a change',
    );
  }
}

/** Follows Home Assistant's own copies of brought-over automations (registered by the house service). */
export interface HouseHaOriginalsFollower {
  /** The bridge saw originals on or off. */
  seen(sourceId: string, seen: readonly HaOriginalSeen[]): void;
  /** The brought-over automations of a burrow changed: follow their originals as they are now. */
  followAgain(burrowId: string): void | Promise<void>;
}

const followerByServices = new WeakMap<Services, HouseHaOriginalsFollower>();

/** Registers the originals' follower (null removes it). */
export function setHouseHaOriginalsFollower(
  services: Services,
  follower: HouseHaOriginalsFollower | null,
): void {
  if (follower === null) followerByServices.delete(services);
  else followerByServices.set(services, follower);
}

/** Hands the follower what the bridge saw. */
export function houseHaOriginalsSeen(
  services: Services,
  sourceId: string,
  seen: readonly HaOriginalSeen[],
): void {
  followerByServices.get(services)?.seen(sourceId, seen);
}

/** After an import or removal: the follower follows the originals the burrow has now. Its failure is only logged. */
export async function followHouseHaOriginalsAgain(services: Services, burrowId: string): Promise<void> {
  try {
    await followerByServices.get(services)?.followAgain(burrowId);
  } catch (err) {
    services.log.warn(
      { burrowId, err: err instanceof Error ? err.message : String(err) },
      'house could not follow Home Assistant’s originals again',
    );
  }
}
