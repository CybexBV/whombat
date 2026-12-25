// What a published Android build and the small updates made for it are both built with. One place, so an update can never
// be made for another server or another Firebase project than the app it goes into.
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { product } from './product.mjs';

/**
 * Production is the only environment (docs/decisions/one-environment.md). `local` is for trying an update in the
 * emulator: control's part on this computer, as the emulator reaches it. It is never published: `deploy.sh` and the
 * checks of the APK take only production's address.
 */
export const ENVIRONMENTS = {
  prod: { control: 'https://api.whombat.com', ui: 'https://app.whombat.com' },
  local: { control: 'http://10.0.2.2:8790', ui: 'https://app.whombat.com', insecure: true },
};

export const configFolder = join(homedir(), '.config/whombat/android');

export function releaseTarget(name = 'prod') {
  const target = ENVIRONMENTS[name];
  if (!target) throw new Error('--env must be prod (the default) or local');
  return target;
}

/** Firebase: without it the published app can't receive pushes (“Not available”). */
export function firebaseConfig() {
  const file =
    process.env.GOOGLE_SERVICES_JSON || join(homedir(), '.config/whombat/firebase/google-services.json');
  if (!existsSync(file))
    throw new Error(`no Firebase config (${file}): the published app couldn't receive notifications`);
  const firebase = JSON.parse(readFileSync(file, 'utf8'));
  if (!firebase.client?.some((c) => c.client_info?.android_client_info?.package_name === product.bundle))
    throw new Error(`Firebase config has no client for ${product.bundle}`);
  return file;
}

export function releaseEnv(name = 'prod') {
  const target = releaseTarget(name);
  return {
    EXPO_PUBLIC_WHOMBAT_PRODUCT: product.id,
    EXPO_PUBLIC_WHOMBAT_CONTROL_URL: target.control,
    EXPO_PUBLIC_WHOMBAT_UI_URL: target.ui,
    GOOGLE_SERVICES_JSON: firebaseConfig(),
    ...(target.insecure ? { EXPO_PUBLIC_ALLOW_INSECURE_HTTP: '1' } : {}),
  };
}
