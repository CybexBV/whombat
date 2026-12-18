/**
 * The Whombat app hands on a Whombat Home link it still receives (docs/decisions/product-apps.md): an older app's link,
 * an association the phone cached from before, a link in a message or a notification. It opens as the hosted app's own
 * address (`homeForwardUrl`): Whombat Home where it is installed, else the browser. Nothing in Whombat opens it or acts
 * on it.
 */
import { appForLinkPath } from '@whombat/protocol';
import { Linking } from 'react-native';
import { UI_ORIGINS } from '../managed/config';
import { homeForwardUrl } from './homeLinks';
import { appScreenUrlForPath } from './routes';

/** The same address back within this time came straight back to this app: the browser inside the app shows it. */
const BACK_AGAIN_MS = 10_000;
let last: { url: string; at: number } | null = null;

/** Hands the link on when it is Whombat Home's, and says whether it was. */
export function forwardHomeLink(url: string | null | undefined, now: number = Date.now()): boolean {
  if (!url) return false;
  const target = homeForwardUrl(url, UI_ORIGINS);
  if (!target) return false;
  const again = last !== null && last.url === target && now - last.at < BACK_AGAIN_MS;
  last = { url: target, at: now };
  if (again)
    void import('expo-web-browser').then((browser) => browser.openBrowserAsync(target)).catch(() => {});
  else void Linking.openURL(target).catch(() => {});
  return true;
}

/**
 * The same for a path of the hosted app a link carried (`/homebox/<key>`, `/home/join#…`, a Whombat's old Home section
 * at `/home/rooms/<id>`), read as the app reads any path: a Whombat's `/home`, the old name of Connections, stays here.
 */
export function forwardHomePath(path: string): boolean {
  const ui = UI_ORIGINS[0]?.replace(/\/+$/, '');
  const pathname = path.split(/[?#]/)[0] ?? '';
  if (ui && appForLinkPath(pathname) === 'home') return forwardHomeLink(`${ui}${path}`);
  return forwardHomeLink(appScreenUrlForPath(path));
}
