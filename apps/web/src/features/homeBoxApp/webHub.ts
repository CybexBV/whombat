/**
 * The Home boxes service as each kind of web app makes it (docs/decisions/home.md): app.whombat.com over all of the
 * person's Whombats in its pool, and a page that holds one Whombat (the box's own page, a single Whombat) over that
 * one. Both keep this browser's own key and list the same way.
 */
import type { ApplianceSession } from '@whombat/client/session';
import { currentLocale } from '../../i18n/provider';
import { browserLabel } from '../../managed/keys';
import { createHomeBoxHub, type HomeBoxHub, type HomeBoxHubOptions } from './hub';
import { webHomeIdentity, webOwnHomeBoxes } from './stores';

/** What every web app's hub shares: this browser's key and list, its name, the app's version and language. */
export function webHubBasics(): Pick<
  HomeBoxHubOptions,
  'identity' | 'own' | 'appVersion' | 'deviceName' | 'lang'
> {
  return {
    identity: webHomeIdentity(),
    own: webOwnHomeBoxes(),
    appVersion: import.meta.env.VITE_WHOMBAT_VERSION || '0.0.0',
    deviceName: () => browserLabel(),
    lang: currentLocale,
  };
}

/**
 * The hub of a page holding one Whombat: its Home boxes come from that Whombat (once its pages lend their session)
 * and from this browser's own list. Its Home boxes open in its own pages, so there is no other Whombat to switch to.
 */
export function singleWhombatHomeBoxHub(input: {
  device: string;
  name: string | null;
  key: string | null;
  session: ApplianceSession;
}): HomeBoxHub {
  return createHomeBoxHub({
    ...webHubBasics(),
    whombats: () => [
      {
        device: input.device,
        name: input.name ?? 'Whombat',
        online: input.session.state().status === 'open',
        // Its owner's session answers its links; anyone else's is refused, and then it lists none.
        owner: true,
        speaksHome: false,
        key: input.key,
        boxes: null,
      },
    ],
    subscribeWhombats: (listener) => input.session.onState(() => listener()),
    session: (device) => (device === input.device ? input.session : null),
    open: () => {},
    openWhombat: () => {},
  });
}
