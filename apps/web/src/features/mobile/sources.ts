import type { AndroidDownload, ControlApi } from '@whombat/client/managed';
import { type ApplianceSession, sessionOps } from '@whombat/client/session';
import { type AppProduct, mobilePagePath } from './product';
import type { PhoneSignInDeps } from './usePhoneSignIn';

/**
 * The phone sign-in over control and, with a Whombat open, its pairing calls. Home's (`app: 'home'`) signs the Home
 * app in to the account only: a code for Home never names a Whombat.
 */
export function phoneSignInDeps(
  control: ControlApi,
  session: ApplianceSession | null,
  appliance: { device: string; peerId: string } | null,
  app: AppProduct = 'whombat',
): PhoneSignInDeps {
  return {
    control,
    origin: window.location.origin,
    app,
    appliance:
      appliance && session && app === 'whombat'
        ? {
            ...appliance,
            lookup: async (code) => {
              const found = await sessionOps.pairLookup(session, code);
              return { label: found.label, platform: found.platform, fingerprint: found.fingerprint };
            },
            approve: async (input) => {
              await sessionOps.pairApprove(session, input);
            },
          }
        : null,
  };
}

/** Fixture mode (Storybook, tests, the visual suite): a published APK, no network. */
export const FIXTURE_DOWNLOAD: AndroidDownload = {
  version: '0.16.0',
  versionCode: 16000,
  size: 41_234_567,
  sha256: '0'.repeat(64),
  publishedAt: '2026-09-30T12:00:00.000Z',
  url: 'https://api.whombat.com/v1/downloads/android/whombat-0.16.0.apk',
};

/** Fixture mode's Home APK: Home's own package, named as such. */
export const FIXTURE_HOME_DOWNLOAD: AndroidDownload = {
  version: '1.0.0',
  versionCode: 1_000_000,
  size: 28_456_789,
  sha256: '1'.repeat(64),
  publishedAt: '2026-12-18T12:00:00.000Z',
  url: 'https://api.whombat.com/v1/downloads/android/whombat-home-1.0.0.apk',
  app: 'home',
};

/** Fixture mode's APK for `app`. */
export function fixtureDownload(app: AppProduct): AndroidDownload {
  return app === 'home' ? FIXTURE_HOME_DOWNLOAD : FIXTURE_DOWNLOAD;
}

/**
 * Where a page that can't ask control sends people for the Android app: the hosted app's public `/mobile` page
 * (AP-526), the same page the website's download page and the phone app's “Update the app” open.
 */
export const PUBLIC_MOBILE_PAGE = 'https://app.whombat.com/mobile';

/** The hosted app's public page for `app`'s download (Home's: `/mobile?app=home`). */
export function publicMobilePage(app: AppProduct): string {
  return new URL(mobilePagePath(app), PUBLIC_MOBILE_PAGE).toString();
}

/**
 * A Whombat's own page has no control session, and its CSP connects to its own origin only (hermes-engine-app.md
 * AP-5322), so it can't ask control for the APK: the browser refuses before the question leaves the page. It links to
 * the public page instead, and asks nothing (mobile-qr.md AP-525, amended).
 */
export const boxAndroidDownload = (): Promise<'elsewhere'> => Promise.resolve('elsewhere');
