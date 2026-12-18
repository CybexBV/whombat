/**
 * The Whombat app's start (docs/decisions/product-apps.md): the assistant and work. Nothing it loads reaches Whombat
 * Home: no home's pages, key, alerts or widget, and none of the phone services only Home has (who's home, the home
 * network, the battery), which a Whombat build leaves out of the app (plugins/with-product-modules.cjs).
 */
import { DEMO } from '../data/config';
import type { ProductStart } from './start';

/** From index.ts, before anything else: shares from other apps (AP-715) are held from the start, before anyone signs in. */
export function bootWhombat(): void {
  (
    require('../navigation/ShareIntentBridge') as typeof import('../navigation/ShareIntentBridge')
  ).startShareCapture();
}

/**
 * From App.tsx, while the fonts load. The demo build (`EXPO_PUBLIC_WHOMBAT_MODE=fixtures`) never loads the managed app,
 * and the managed app never the demo world; the managed app starts loading what its first screen needs now (AP-920).
 */
export function startWhombat(): ProductStart {
  if (DEMO)
    return {
      Body: (require('../demo/DemoRoot') as typeof import('../demo/DemoRoot')).DemoRoot,
      Beside: null,
    };
  const managed = require('../managed/ManagedApp') as typeof import('../managed/ManagedApp');
  managed.startManagedApp();
  // A newer Android app, said once per version over whatever screen is open (update-check.md).
  return { Body: managed.ManagedApp, Beside: managed.ManagedUpdatePrompt };
}
