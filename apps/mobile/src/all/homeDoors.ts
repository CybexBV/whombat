/**
 * The ways from Whombat's Inbox into a home's own pages on the phone (docs/decisions/product-apps.md PAPP-01, PAPP-13,
 * PAPP-14): Rooms, Energy, Devices, a new automation and Ask. Each is a plain https link to the page on the hosted app,
 * which Whombat Home opens where it is installed (its verified links) and the browser where it isn't. Ask opens the
 * home's assistant page on the web, where one tab holds the person's Home and Whombat sessions together.
 *
 * A link names the home and the page, nothing else: no reading, question, token or anything to do goes in it. Pure, so
 * it is unit-tested.
 */
import { homeBoxPath } from '@whombat/client/home-box-app';

export type HomeDoorKey = 'rooms' | 'energy' | 'devices' | 'routine' | 'ask';

/** The doors in their order, each with its page under `/homebox/<key>`. */
export const HOME_DOORS: readonly { key: HomeDoorKey; path: string }[] = [
  { key: 'rooms', path: '/rooms' },
  { key: 'energy', path: '/energy' },
  { key: 'devices', path: '/devices' },
  { key: 'routine', path: '/automations/new' },
  { key: 'ask', path: '/assistant' },
];

/** Ask is a page only the website has: it opens in the browser, never through Whombat Home. */
export function homeDoorOnWeb(key: HomeDoorKey): boolean {
  return key === 'ask';
}

/** The hosted app's address of a door, or null without an origin (a build that names none opens nothing). */
export function homeDoorUrl(
  uiOrigin: string | null | undefined,
  box: string,
  key: HomeDoorKey,
): string | null {
  const origin = uiOrigin?.replace(/\/+$/, '');
  const door = HOME_DOORS.find((d) => d.key === key);
  if (!origin || !door || !box.trim()) return null;
  return `${origin}${homeBoxPath(box, door.path)}`;
}
