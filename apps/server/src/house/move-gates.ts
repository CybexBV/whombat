/**
 * What a device move waits for on this server: house automations running (a take-over integration's devices may be
 * named by automations) and Whombat's own Apple Home bridge running (a device Home Assistant showed in Apple Home).
 * Its own module so the Apple Home feeder and the automation runtime can set them without importing moving.
 */
import type { Services } from '../services';

export interface HouseMoveGates {
  houseAutomationsReady: boolean;
  appleHomeBridgeReady: boolean;
}

const gatesByServices = new WeakMap<Services, HouseMoveGates>();

function gatesFor(services: Services): HouseMoveGates {
  let g = gatesByServices.get(services);
  if (!g) {
    g = { houseAutomationsReady: false, appleHomeBridgeReady: false };
    gatesByServices.set(services, g);
  }
  return g;
}

/** Called by the house automation runtime once house automations are active on this server. */
export function registerHouseAutomationsReady(services: Services, ready: boolean): void {
  gatesFor(services).houseAutomationsReady = ready;
}

/** Called by Whombat's Apple Home bridge once it is active on this server. */
export function registerHouseAppleHomeBridgeReady(services: Services, ready: boolean): void {
  gatesFor(services).appleHomeBridgeReady = ready;
}

/** Tests only: sets feature-readiness gates for take-over integrations and Apple Home-exposed devices. */
export function setHouseMoveGatesForTest(services: Services, patch: Partial<HouseMoveGates>): void {
  const g = gatesFor(services);
  if (patch.houseAutomationsReady !== undefined) g.houseAutomationsReady = patch.houseAutomationsReady;
  if (patch.appleHomeBridgeReady !== undefined) g.appleHomeBridgeReady = patch.appleHomeBridgeReady;
}

/** The gates as they are now. */
export function houseMoveGatesFor(services: Services): HouseMoveGates {
  return gatesFor(services);
}
