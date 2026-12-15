/**
 * Unified Home removal on the phone: clears the home-screen widget, unregisters phone notifications (or marks a pending
 * unregister when no session is open / the box is unreachable), stops geofencing immediately, and removes the local
 * Home record. Used by both People's Forget action and Manage your Whombats' Remove action.
 */
import type { HomeAppApi } from '@whombat/client/home-box-app';
import { WhombatLive } from '../../modules/whombat-live';
import type { HomeDevice } from './device';
import { dropHomeBox } from './held';
import { forgetHomePhonePush } from './notify';

export function forgetHomeOnPhone(
  box: string,
  options: { device: HomeDevice; app?: HomeAppApi | null },
): void {
  void WhombatLive.clearHomeWidget(box).catch(() => {});
  void forgetHomePhonePush(options.device.push, options.app ?? null, box);
  // Stop who's-home geofencing immediately (loaded lazily because it brings in location modules).
  void (require('../homePresence/runtime') as typeof import('../homePresence/runtime'))
    .homeGeofence()
    .stop(box)
    .catch(() => {});
  options.device.own.remove(box);
  dropHomeBox(box);
}
