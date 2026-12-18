/**
 * Opens a hand-off to the website (`homeWebHandoff`) in the app's own browser, one tab: Safari's view on iOS, a Custom
 * Tab on Android. The promise settles once the person is back in Whombat Home: on iOS when they close the browser; on
 * Android, whose browser doesn't wait, when the app comes back to the front after the browser sent it to the
 * background. Only iOS can fall back to the system browser. Nothing comes back
 * from the website: the page that opened it reads the home again.
 */
import { AppState, type AppStateStatus, Linking, Platform } from 'react-native';

interface Subscription {
  remove(): void;
}

/** What opening needs, so a test can stand in for the browser and the app's state. */
export interface HomeWebOpener {
  platform: 'ios' | 'android';
  /** The in-app browser. */
  browser(url: string): Promise<{ type: string }>;
  /** The iOS system browser, where the in-app one can’t open. */
  system(url: string): Promise<unknown>;
  watch(listener: (state: AppStateStatus) => void): Subscription;
}

const nativeOpener: HomeWebOpener = {
  platform: Platform.OS === 'ios' ? 'ios' : 'android',
  async browser(url) {
    const WebBrowser = await import('expo-web-browser');
    return WebBrowser.openBrowserAsync(url, { showTitle: true, enableBarCollapsing: true });
  },
  system: (url) => Linking.openURL(url),
  watch: (listener) => AppState.addEventListener('change', listener),
};

/**
 * Opens `url` and settles once the person is back. Rejects only when no browser could open it, so the sheet can say
 * so. iOS's own sheets (a passkey, Face ID) only make the app inactive for a moment: only the background counts as
 * having left.
 */
export function openHomeWeb(url: string, opener: HomeWebOpener = nativeOpener): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let left = false;
    let settled = false;
    let sub: Subscription | null = null;
    const done = (fail?: unknown) => {
      if (settled) return;
      settled = true;
      sub?.remove();
      if (fail === undefined) resolve();
      else reject(fail);
    };
    // Watched from the start where the browser doesn't wait: it may send the app to the background before it answers.
    const watch = () => {
      sub ??= opener.watch((state) => {
        if (state === 'background') left = true;
        else if (state === 'active' && left) done();
      });
    };
    if (opener.platform === 'android') watch();
    opener.browser(url).then(
      (result) => {
        if (opener.platform === 'ios' || result.type !== 'opened') done();
      },
      (error: unknown) => {
        // Android handles this verified App Link in Home itself. Opening it again would never leave the app.
        if (opener.platform === 'android') return done(error ?? new Error('No browser'));
        watch();
        opener.system(url).then(
          () => {},
          (error: unknown) => done(error ?? new Error('No browser')),
        );
      },
    );
  });
}
