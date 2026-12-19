/**
 * The ways from Whombat's Inbox into a home's own pages on the phone (docs/decisions/product-apps.md PAPP-01, PAPP-13,
 * PAPP-14): Rooms, Energy, Devices, a new automation and Ask. Each is a plain https link to the page on the hosted app,
 * which Whombat Home opens where it is installed (its verified links) and the browser where it isn't. Ask opens the
 * home's assistant page on the web, where one tab holds the person's Home and Whombat sessions together.
 *
 * A link names the home and the page, nothing else: no reading, question, token or anything to do goes in it. Pure, so
 * it is unit-tested.
 */
import type { HomeDoorKey } from '@whombat/client/unified';

export { homeDoorUrl } from '@whombat/client/home-box-app';
export { HOME_DOORS, type HomeDoorKey } from '@whombat/client/unified';

/** Ask is a page only the website has: it opens in the browser, never through Whombat Home. */
export function homeDoorOnWeb(key: HomeDoorKey): boolean {
  return key === 'ask';
}
