/**
 * The Whombat Home app's start (docs/decisions/product-apps.md): the household's homes, on their own. Nothing it loads
 * reaches Whombat's pages or the phone services only Whombat has (sharing into the app, photos for Chat, voice typing),
 * which a Home build leaves out of the app (plugins/with-product-modules.cjs).
 */
import type { ComponentType } from 'react';
import { DEMO } from '../data/config';
import type { ProductStart } from './start';

/**
 * From index.ts, before anything else. Who's home from the phone's location: a crossing can start the app without a
 * screen, and the phone runs the task it was given at once, so the task exists first. Then the circles are watched
 * again and what waits goes out.
 */
export function bootHome(): void {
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
  const { HomeProductApp, startHomeProductApp } = require('../homeBoxApp/HomeProductApp') as {
    HomeProductApp: ComponentType;
    startHomeProductApp(): unknown;
  };
  if (!DEMO) {
    (require('../homeBoxApp/native') as typeof import('../homeBoxApp/native')).prewarmHomeDevice();
    startHomeProductApp();
  }
  const { HomeWidgetTaps } = require('../live/HomeWidgetTaps') as typeof import('../live/HomeWidgetTaps');
  return { Body: HomeProductApp, Beside: DEMO ? null : HomeWidgetTaps };
}
