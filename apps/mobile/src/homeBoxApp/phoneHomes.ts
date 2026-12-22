/**
 * The phone's own ways with the homes on Whombat Home's first screen (docs/decisions/product-apps.md): a session to
 * each home this phone keeps, shared with the home's pages when they open (its line, its devices that need a look and
 * its rename), and what forgetting one stops on this phone.
 */
import { homeBoxEntries } from '@whombat/client/home-box/v2';
import type { HomeAppApi, OwnHomeBox } from '@whombat/client/home-box-app';
import type { HeldHomeSession } from '@whombat/client/managed/react';
import { WhombatLive } from '../../modules/whombat-live';
import { forgetPlaceChoice } from '../homePresence/file';
import { forgetLive } from '../homePresence/live';
import { forgetHomeKept } from '../screens/homeBox/homeKept';
import { phoneHomeAgentLinks } from './agentLinks';
import type { HomeDevice } from './device';
import { dropHomeBox, holdHomeBox } from './held';
import { nativeHomeDevice } from './native';
import { forgetHomePhonePush } from './notify';
import { homePhoneLocation } from './phoneLocation';
import { connectHomeBox } from './scope';

/**
 * The first screen's session to a home this phone keeps: the same one its pages share when they open, trying the ways
 * this phone's record of it lists at each try (its home network, then its own Link).
 */
export function holdPhoneHome(
  home: OwnHomeBox,
  locale: () => string,
  device: HomeDevice = nativeHomeDevice(),
): HeldHomeSession {
  const latest = {
    get current() {
      const now = device.own.list().find((b) => b.box === home.box) ?? home;
      return { entry: homeBoxEntries({ own: [now], app: 'phone' })[0] ?? null, locale: locale() };
    },
  };
  const held = holdHomeBox(home.box, () => connectHomeBox(home.box, device, latest));
  return { connection: held.connection, release: () => held.release() };
}

/**
 * What forgetting a home stops on this phone besides its record, as the home's own Forget does: its widget, what was
 * folded, hidden or picked for it, who's home from this phone and its messages (told to the home while the session still
 * answers, else marked to tell it later).
 * The session goes last.
 */
export async function tidyPhoneHome(
  box: string,
  api: HomeAppApi | null,
  device: HomeDevice = nativeHomeDevice(),
): Promise<void> {
  forgetPlaceChoice(box);
  // Nobody's assistant choice, folds or hidden lines for a home this phone no longer keeps stay behind.
  if (!device.demo) phoneHomeAgentLinks().forgetHome(box);
  forgetHomeKept(box);
  void WhombatLive.clearHomeWidget(box).catch(() => {});
  // The phone's geofencing loads only now: it brings in location modules.
  void homePhoneLocation(device)
    .stop(box)
    .catch(() => {});
  try {
    // The list has already lost this home. Keep its open session until both cleanups finish.
    await Promise.all([forgetLive(box, undefined, api), forgetHomePhonePush(device.push, api, box)]);
  } finally {
    dropHomeBox(box);
  }
}
