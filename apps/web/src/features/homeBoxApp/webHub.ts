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
 * Whether the person owns it is read from the Whombat each time the session opens; until then, and when it can't be
 * read, they are not its owner: their joins name no link and its own Home calls aren't asked.
 */
export function singleWhombatHomeBoxHub(input: {
  device: string;
  name: string | null;
  key: string | null;
  session: ApplianceSession;
  /** The person's role on this Whombat, as its `me` says. */
  readRole: () => Promise<'owner' | 'member' | null>;
}): HomeBoxHub {
  const listeners = new Set<() => void>();
  let owner = false;
  let reading = false;
  const tell = () => {
    for (const listener of [...listeners]) listener();
  };
  const learnRole = () => {
    if (reading || input.session.state().status !== 'open') return;
    reading = true;
    Promise.resolve()
      .then(() => input.readRole())
      .then(
        (role) => role === 'owner',
        () => false,
      )
      .then((next) => {
        reading = false;
        if (next === owner) return;
        owner = next;
        tell();
      });
  };
  input.session.onState(() => {
    learnRole();
    tell();
  });
  learnRole();
  return createHomeBoxHub({
    ...webHubBasics(),
    whombats: () => [
      {
        device: input.device,
        name: input.name ?? 'Whombat',
        online: input.session.state().status === 'open',
        owner,
        speaksHome: false,
        key: input.key,
        boxes: null,
      },
    ],
    subscribeWhombats: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    session: (device) => (device === input.device ? input.session : null),
    open: () => {},
    openWhombat: () => {},
  });
}
