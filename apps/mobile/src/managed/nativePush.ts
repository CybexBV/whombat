/**
 * Native Expo push permissions, token lookup and token-change subscription shared by Whombat (`usePush.ts`) and
 * Whombat Home (`homeBoxApp/native.ts`, `homeBoxApp/HomeProductApp.tsx`). Kept apart from `useManagedPush` so Home
 * builds do not pull Whombat's query invalidations, Desk query keys or managed push registration.
 */
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { APP_ID } from '../product';
import { allowedQuietly, osMajor, type PushFacts, pushFacts } from '../push/autoOn';
import { devRelayToken } from '../push/registration';
import { pushAddress } from '../push/useElsewhere';
import { PUSH_RELAY } from './config';
import type { NativePush } from './push';

/**
 * iOS's quiet notifications: no question shows, they wait in Notification Center, and iOS offers Keep or Turn off. The
 * alert, badge and sound are what Keep turns on.
 */
const QUIETLY = { ios: { allowProvisional: true, allowAlert: true, allowBadge: true, allowSound: true } };

const PLATFORM: PushFacts['platform'] =
  Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'other';

/** Where the phone stands, without asking (`notNow`: said on this phone). */
export async function readPushFacts(notNow: boolean): Promise<PushFacts> {
  return pushFacts(await Notifications.getPermissionsAsync(), PLATFORM, osMajor(Platform.Version), notNow);
}

/**
 * The phone's push token changed. Asking for the token (`getDevicePushTokenAsync`) also sends it as this event, on
 * Android every time, so an event with the token the app already has is no change: answering it by registering again
 * would ask for the token again, forever (the Home box's switch kept turning on).
 */
export function onPushTokenChanged(listener: () => void): () => void {
  const sub = Notifications.addPushTokenListener((token) => {
    if (String(token.data) === pushAddress.get()) return;
    listener();
  });
  return () => sub.remove();
}

export const expoNativePush: NativePush = {
  platform: Platform.OS === 'ios' ? 'apns' : 'fcm',
  appId: APP_ID,
  async permission(how) {
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) return 'granted';
    if (how === 'ask') {
      // On an iPhone allowed quietly this is the question that turns them into alerts.
      if (!current.canAskAgain) return allowedQuietly(current) ? 'granted' : 'denied';
      const answer = await Notifications.requestPermissionsAsync();
      return answer.granted || allowedQuietly(answer) ? 'granted' : 'denied';
    }
    if (allowedQuietly(current)) return 'granted';
    const never = current.canAskAgain && current.status === 'undetermined';
    if (how === 'quietly' && never && Platform.OS === 'ios') {
      const answer = await Notifications.requestPermissionsAsync(QUIETLY);
      if (answer.granted || allowedQuietly(answer)) return 'granted';
      return answer.status === 'denied' ? 'denied' : 'undetermined';
    }
    return never ? 'undetermined' : 'denied';
  },
  async token() {
    // The address also tells which Whombat a notification came from (`useElsewhere`).
    const learnt = (address: string) => {
      pushAddress.set(address);
      return address;
    };
    try {
      return learnt(String((await Notifications.getDevicePushTokenAsync()).data));
    } catch (error) {
      // Test builds without Firebase: control's FCM stand-in delivers this token's pushes with adb
      // (`scripts/push.mjs fcm`). Never in a shipped build (the variable isn't set there).
      if (PUSH_RELAY) return learnt(devRelayToken(Device.osBuildId ?? Device.modelName ?? 'device'));
      throw error;
    }
  },
};
