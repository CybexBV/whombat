/**
 * The app's build-time configuration (AP-27): cloud sign-in against control, then end-to-end sessions with Whombats.
 */

import { APP_ID, IS_HOME } from '../product';

export const CONTROL_URL = (process.env.EXPO_PUBLIC_WHOMBAT_CONTROL_URL || 'https://api.whombat.com').replace(
  /\/+$/,
  '',
);

/** Origins of the hosted UI whose `/auth/verify#token=…` links this app accepts. */
export const UI_ORIGINS: readonly string[] = (
  process.env.EXPO_PUBLIC_WHOMBAT_UI_URL || 'https://app.whombat.com'
)
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

/** Test builds without Firebase (see env.d.ts). */
export const PUSH_RELAY = process.env.EXPO_PUBLIC_WHOMBAT_PUSH_RELAY === '1';

/** A fallback label when Expo cannot supply this app's version. Never guess a build number for a security check. */
export const APP_BUILD = APP_ID;

/**
 * Where a newer build of this app comes from, opened by the “Update the app” gates and the skew notice: the hosted UI's
 * Mobile app page with the Android download (CT-191), until the store listing exists (AP-537).
 */
export const UPDATE_URL = `${UI_ORIGINS[0] ?? 'https://app.whombat.com'}/mobile${IS_HOME ? '?app=home' : ''}`;
