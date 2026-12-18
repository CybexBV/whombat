/**
 * App downloads served by control (CT-191): until the phone apps are in the stores, each Android app (Whombat, Whombat
 * Home) is a signed APK that the hosted UI's “Mobile app” page links to. Public: the file is the same for everyone.
 */
import { AppProduct, appProductOf } from '@whombat/protocol/session';
import { z } from 'zod';
import { controlEndpoint } from './endpoint.js';

export const AndroidDownload = z.object({
  /** The app's version (`0.16.0`) and Android `versionCode`. */
  version: z.string().min(1).max(40),
  versionCode: z.number().int().positive(),
  /** Bytes. */
  size: z.number().int().positive(),
  /** Hex SHA-256 of the APK. */
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  publishedAt: z.iso.datetime({ offset: true }),
  /** Absolute URL of the APK on control (`https://api.whombat.com/v1/downloads/android/whombat-0.16.0.apk`). */
  url: z.url(),
  /** Which app the APK is (4.28). Absent from an older control, which hands out Whombat's only: `whombat`. */
  app: AppProduct.optional(),
});
export type AndroidDownload = z.infer<typeof AndroidDownload>;

/**
 * The download only when it is `app`'s, else null. An updater takes nothing else, so the Home app never installs
 * Whombat's APK (from an older control that doesn't know `?app=`, which answers Whombat's) and Whombat never Home's.
 */
export function androidDownloadFor(
  app: AppProduct,
  download: AndroidDownload | null,
): AndroidDownload | null {
  return download !== null && appProductOf(download.app) === app ? download : null;
}

/**
 * Which Android app a phone asks for: Production gets a new app only when a release reaches Production, Beta every
 * published build. A phone follows Beta when one of its Whombats does. No channel is Production (apps from before the
 * channels ask without one).
 */
export const AppChannel = z.enum(['production', 'beta']);
export type AppChannel = z.infer<typeof AppChannel>;

export const downloadsApi = {
  android: controlEndpoint({
    id: 'downloads.android',
    method: 'GET',
    path: '/downloads/android',
    auth: 'none',
    query: z.object({ channel: AppChannel.optional(), app: AppProduct.optional() }),
    summary:
      'The Android app this control hands out on a channel (`?channel=beta`; none or unknown: production), null when none is published. Beta answers the newer of Beta’s and Production’s builds. `?app=home` asks for Whombat Home’s app, with its own files and channels (none: Whombat’s, as before); an `app` control doesn’t know is `invalid`, never another app’s. The answer names its `app`. The APK itself is `GET /v1/downloads/android/<file>` (`application/vnd.android.package-archive`, an attachment).',
    response: z.object({ android: AndroidDownload.nullable() }),
  }),
};
