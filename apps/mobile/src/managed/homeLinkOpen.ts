/**
 * Opening a Whombat Home's link in the managed app (`navigation/homeLinks.ts` decides where): always the Home box's own
 * pages, over the Whombat shown now when there is one, else by themselves.
 */
import { useEffect } from 'react';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';
import { homePagesOver } from '../homeBoxApp/over';
import { homeLinkWay } from '../navigation/homeLinks';
import type { IncomingLink } from './incoming';

type HomeIncoming = Extract<IncomingLink, { kind: 'home' }>;

/**
 * With no account signed in (or a joined Whombat on screen): the Home box's own pages, over that Whombat when it is
 * shown. Signed in (or still asking control), the account's tree takes it (`signedInHomeLink`).
 */
export function useSignedOutHomeLinks(
  linkIn: IncomingLink | null,
  input: {
    /** A Whombat this phone joined is on screen. */
    showing: boolean;
    signedOut: boolean;
    taken: () => void;
    openHomes: (start: HomeOnlyStart) => void;
  },
): void {
  const { showing, signedOut, taken, openHomes } = input;
  useEffect(() => {
    if (linkIn?.kind !== 'home' || (!showing && !signedOut)) return;
    taken();
    const way = homeLinkWay(linkIn, homePagesOver.open);
    if (way.way === 'homeOnly') openHomes(way.start);
  }, [linkIn, showing, signedOut, taken, openHomes]);
}

/** Signed in: the Home box's own pages, over the account's Whombat shown now when there is one, else by themselves. */
export function signedInHomeLink(
  link: HomeIncoming,
): { name: 'open' } | { name: 'homes'; start: HomeOnlyStart } {
  const way = homeLinkWay(link, homePagesOver.open);
  return way.way === 'homeOnly' ? { name: 'homes', start: way.start } : { name: 'open' };
}
