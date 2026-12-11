/**
 * What the person can reach from a home's pages beyond the home itself (docs/decisions/multi-box.md): their account
 * page and signing out, given by the place that holds the home's pages (the account site, or the app around them).
 * Kept apart from the pages' own code so the hosted app's start can give it without loading them.
 */
import { createContext, useContext } from 'react';

export interface HomeFrameAccount {
  /** Opens the account page; signs in first when the person isn't signed in (`signedIn` false). */
  onAccount: () => void;
  /** Signs out on this browser; null where there is nothing to sign out of. */
  onSignOut: (() => void) | null;
  signedIn: boolean;
}

const HomeFrameAccountContext = createContext<HomeFrameAccount | null>(null);

export const HomeFrameAccountProvider = HomeFrameAccountContext.Provider;

/** The account's ways from a home's pages, or null where the place holding them gives none. */
export function useHomeFrameAccount(): HomeFrameAccount | null {
  return useContext(HomeFrameAccountContext);
}

/** Where the account page shows your passkey: `/account#your-passkey` scrolls to it. */
export const ACCOUNT_PASSKEY_HASH = '#your-passkey';

/**
 * Opens the account page from anywhere on app.whombat.com (a Whombat's Settings, a home's): the account site's own
 * address change, which the app around the pages follows; `passkey` goes straight to your passkey there.
 */
export function openAccountPage(part?: 'passkey'): void {
  window.history.pushState(null, '', `/account${part === 'passkey' ? ACCOUNT_PASSKEY_HASH : ''}`);
  window.dispatchEvent(new Event('whombat:navigate'));
}
