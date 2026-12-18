/**
 * A home's page only the hosted app has (the wall screen, Discover, a page newer than this app), opened from a link in
 * the app's own browser: a Custom Tab on Android, Safari's view on iOS. The page asks for the person's way in itself,
 * and the wall screen keeps its restricted view there. The phone is never asked to open the address: Whombat Home
 * opens every `/homebox` address, so it would come straight back here. The same address again within moments is that
 * loop and opens nothing; a phone without the in-app browser opens nothing either, rather than ask the phone.
 */

/** The in-app browser, so a test can stand in for it. */
export type HomeWebBrowser = (url: string) => Promise<unknown>;

const inAppBrowser: HomeWebBrowser = async (url) => {
  const WebBrowser = await import('expo-web-browser');
  return WebBrowser.openBrowserAsync(url, { showTitle: true, enableBarCollapsing: true });
};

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
