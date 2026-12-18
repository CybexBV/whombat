/**
 * The Whombat Home app's start (docs/decisions/product-apps.md): the household's homes, on their own. Nothing it loads
 * reaches Whombat's pages or the phone services only Whombat has (sharing into the app, photos for Chat, voice typing),
 * which a Home build leaves out of the app (plugins/with-product-modules.cjs).
 */
import { DEMO } from '../data/config';
import type { ProductStart } from './start';

/**
 * From index.ts, before anything else. Who's home from the phone's location: a crossing can start the app without a
 * screen, and the phone runs the task it was given at once, so the task exists first. Then the circles are watched
 * again and what waits goes out.
 */
export function bootHome(): void {
  // A demo build's homes are made up and live in the app: no real home's circles, tasks or waiting reports start.
  if (process.env.EXPO_PUBLIC_WHOMBAT_MODE === 'fixtures') return;
  (require('../homePresence/tasks') as typeof import('../homePresence/tasks')).defineHomePresenceTasks();
  (require('../homePresence/runtime') as typeof import('../homePresence/runtime')).startHomePresenceUpkeep();
}

/**
 * From App.tsx, while the fonts load: this phone's key for Home, its homes and their start pages are read ahead
 * (`prewarmHomeDevice`), so opening a home never waits on the keystore, and the app's own start runs
 * (`startHomeProductApp`: the account session, the home used last, the check for a newer app). `HomeProductApp` owns
 * everything the app shows, its sign-in and its newer-app prompt; taps on the Home widget do what the tile says beside it.
 */
export function startHome(): ProductStart {
  // A demo build (`EXPO_PUBLIC_WHOMBAT_MODE=fixtures`) is the demo's made-up homes, offline, and never this phone's own.
  // Written where it is used, so Expo's value of it leaves the demo out of a release bundle.
  const Demo =
    process.env.EXPO_PUBLIC_WHOMBAT_MODE === 'fixtures'
      ? (require('../demo/HomeDemoRoot') as typeof import('../demo/HomeDemoRoot')).HomeDemoRoot
      : null;
  if (Demo) return { Body: Demo, Beside: null };
  const { HomeProductApp, startHomeProductApp } =
    require('../homeBoxApp/HomeProductApp') as typeof import('../homeBoxApp/HomeProductApp');
  if (!DEMO) {
    (require('../homeBoxApp/native') as typeof import('../homeBoxApp/native')).prewarmHomeDevice();
    startHomeProductApp();
  }
  const { HomeWidgetTaps } = require('../live/HomeWidgetTaps') as typeof import('../live/HomeWidgetTaps');
  return { Body: HomeProductApp, Beside: DEMO ? null : HomeWidgetTaps };
}
