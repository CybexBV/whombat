/**
 * A home's page only the hosted app has (the wall screen, Discover, a page newer than this app), opened from a link in
 * the app's own browser: a Custom Tab on Android, Safari's view on iOS. The page asks for the person's way in itself,
 * and the wall screen keeps its restricted view there. The phone is never asked to open the address: Whombat Home
 * opens every `/homebox` address, so it would come straight back here. The same address again within moments is that
 * loop and opens nothing; a phone without the in-app browser opens nothing either, rather than ask the phone.
 */

import { Platform } from 'react-native';

/** The in-app browser, so a test can stand in for it. */
export type HomeWebBrowser = (url: string) => Promise<unknown>;

export async function inAppBrowser(url: string) {
  const WebBrowser = await import('expo-web-browser');
  const options = { showTitle: true, enableBarCollapsing: true };
  if (Platform.OS !== 'android') return WebBrowser.openBrowserAsync(url, options);
  // An implicit VIEW for /homebox can resolve to Home itself, even from a Custom Tab.
  const tabs = await WebBrowser.getCustomTabsSupportingBrowsersAsync();
  const browserPackage =
    tabs.preferredBrowserPackage ||
    tabs.defaultBrowserPackage ||
    tabs.browserPackages.find((pkg) => tabs.servicePackages.includes(pkg));
  if (!browserPackage) throw new Error('No browser');
  return WebBrowser.openBrowserAsync(url, { ...options, browserPackage });
}

/** The same address back within this time came straight back from the browser. */
const BACK_AGAIN_MS = 10_000;
let last: { url: string; at: number } | null = null;

/** Opens `url` in the app's own browser, and says whether it did (not the same address straight back). */
export function openHomeWebPage(
  url: string,
  now: number = Date.now(),
  browser: HomeWebBrowser = inAppBrowser,
): boolean {
  if (last !== null && last.url === url && now - last.at < BACK_AGAIN_MS) return false;
  last = { url, at: now };
  void browser(url).catch(() => {});
  return true;
}
