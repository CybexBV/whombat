/**
 * Opening a Whombat Home's link in the managed app (`navigation/homeLinks.ts` decides where): in the Whombat shown or
 * used last, as any link, or the Home-only pages when the phone has no Whombat to open.
 */
import { useEffect } from 'react';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';
import { homeLinkWay } from '../navigation/homeLinks';
import type { IncomingLink } from './incoming';

type HomeIncoming = Extract<IncomingLink, { kind: 'home' }>;

/**
 * With no account signed in: in the joined Whombat shown now, else the Home-only pages. Signed in (or still asking
 * control), the account's tree takes it (`signedInHomeLink`).
 */
export function useSignedOutHomeLinks(
  linkIn: IncomingLink | null,
  links: { push(path: string): void },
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
    const way = homeLinkWay(linkIn, { whombat: showing, showing });
    if (way.way === 'homeOnly') openHomes(way.start);
    else if (way.path) links.push(way.path);
  }, [linkIn, showing, signedOut, links, taken, openHomes]);
}

/**
 * Signed in: in the account's Whombat used last when this phone is let in to it (its navigator, shown now, hears the
 * app's own address by itself), else the Home-only pages.
 */
export function signedInHomeLink(
  link: HomeIncoming,
  at: { lastKnown: { enrolled: boolean } | undefined; showing: boolean },
  links: { push(path: string): void },
): { name: 'open' } | { name: 'homes'; start: HomeOnlyStart } {
  const way = homeLinkWay(link, { whombat: at.lastKnown?.enrolled === true, showing: at.showing });
  if (way.way === 'homeOnly') return { name: 'homes', start: way.start };
  if (way.path) links.push(way.path);
  return { name: 'open' };
}
