/**
 * Where the hosted pages ask control for an Android app to download by hand. Whombat's is Production's, as it always
 * was. Whombat Home's is Production's too; only while Production has none for Home (its first builds go out on Beta)
 * does the page ask Beta, and then it offers that build as a Beta, by name, for someone to choose. The installed apps'
 * own updates never read this. Kept small and pure so the hosted app's start can import it without the pages.
 */
import type { AndroidDownload, ControlApi } from '@whombat/client/managed';
import { androidDownloadFor } from '@whombat/control-contracts';
import type { AppProduct } from './product';

/** An APK a page offers. `beta`: Beta's build, offered only because its app has none in Production yet. */
export type OfferedDownload = AndroidDownload & { readonly beta?: true };

/** Asks for the page's own app's APK; `elsewhere`: this page can't ask control (a Whombat's own page). */
export type DownloadLoader = () => Promise<OfferedDownload | null | 'elsewhere'>;

const HOME = { app: 'home' } as const;

/**
 * `app`'s APK from control. An answer for another app (an older control that doesn't know Home answers Whombat's) is
 * none, never offered in its place. A failed question fails the whole answer, so the card offers to ask again instead
 * of saying none is published.
 */
export function controlAndroidDownload(
  control: Pick<ControlApi, 'androidDownload'>,
  app: AppProduct,
): DownloadLoader {
  if (app !== 'home') return () => control.androidDownload();
  return async () => {
    const production = androidDownloadFor('home', await control.androidDownload(undefined, HOME));
    if (production) return production;
    const beta = androidDownloadFor('home', await control.androidDownload('beta', HOME));
    return beta && { ...beta, beta: true };
  };
}
