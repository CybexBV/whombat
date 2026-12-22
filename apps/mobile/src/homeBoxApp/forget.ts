/**
 * Unified Home removal on the phone: clears the home-screen widget, unregisters phone notifications (or marks a pending
 * unregister when no session is open / the box is unreachable), stops geofencing immediately, and removes the local
 * Home record. Used by both People's Forget action and Manage your Whombats' Remove action.
 *
 * The demo's made-up homes never reached the phone's widget, notifications or encrypted start snapshots, and watch only
 * the demo's circles in memory: forgetting one there changes the demo's own state and nothing of the phone's.
 */
import type { HomeAppApi } from '@whombat/client/home-box-app';
import { WhombatLive } from '../../modules/whombat-live';
import { forgetPlaceChoice } from '../homePresence/file';
import { forgetLive } from '../homePresence/live';
import { forgetHomeKept } from '../screens/homeBox/homeKept';
import { phoneHomeAgentLinks } from './agentLinks';
import type { HomeDevice } from './device';
import { dropHomeBox } from './held';
import { forgetHomePhonePush } from './notify';
import { homePhoneLocation } from './phoneLocation';

export function forgetHomeOnPhone(
  box: string,
  options: { device: HomeDevice; app?: HomeAppApi | null },
): void {
  const { device } = options;
  if (!device.demo) {
    void forgetLive(
      box,
      device.own.list().find((home) => home.box === box),
    );
    forgetPlaceChoice(box);
    void WhombatLive.clearHomeWidget(box).catch(() => {});
    void forgetHomePhonePush(device.push, options.app ?? null, box);
  }
  // Who's home from this phone stops at once (the phone's geofencing loads only now: it brings in location modules).
  void homePhoneLocation(device)
    .stop(box)
    .catch(() => {});
  device.own.remove(box);
  // Nobody's assistant choice, folds or hidden lines for a home this phone no longer keeps stay behind.
  if (!device.demo) phoneHomeAgentLinks().forgetHome(box);
  forgetHomeKept(box);
  dropHomeBox(box, device);
}
