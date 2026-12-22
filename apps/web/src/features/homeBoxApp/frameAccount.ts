/**
 * What the person can reach from a home's pages beyond the home itself (docs/decisions/multi-box.md): their account
 * page and signing out, given by the place that holds the home's pages (the account site, or the app around them).
 * Kept apart from the pages' own code so the hosted app's start can give it without loading them.
 */
import type { HomeAgentCandidate } from '@whombat/client/home-box-app';
import type {
  ApplianceSummary,
  PersonalSignIn,
  PersonalSignInScope,
  PreparedPersonalSignIn,
} from '@whombat/client/managed';
import { createContext, useContext } from 'react';

/**
 * The person's Whombats as a home's assistant page reaches them where the account site holds the home's pages
 * (docs/decisions/product-apps.md): connecting the one Whombat they picked with their passkey, the account's list of
 * Whombats, and adding one to the account. Nothing here opens a Whombat until the person taps Connect.
 */
export interface HomeFrameWhombats {
  /**
   * Lets this browser in at the one Whombat of `scope.only` with the person's passkey (`webHomeAgentConnect`), with the
   * options fetched before the tap where there are some.
   */
  connect(
    scope: PersonalSignInScope,
    candidate: HomeAgentCandidate,
    prepared: PreparedPersonalSignIn | null,
  ): Promise<PersonalSignIn>;
  /** Prepare a Home-key touch for a deep link this browser has never opened. Only the returned action asks for a passkey. */
  prepareHomeUnlock?(box: string): Promise<() => Promise<'open' | 'offline' | 'failed' | 'missing'>>;
  /** Fetches the passkey's options before the tap, so the prompt opens inside it. */
  prepare?(): Promise<PreparedPersonalSignIn>;
  /** This browser's Whombat key, which the touch lets in. */
  endpoint: string;
  /**
   * The account's Whombats, where the account lists them (`webHomeAgentDirectory`: its organization's and its Whombat
   * Link list); rejects when a list couldn't be read.
   */
  directory?: () => Promise<readonly ApplianceSummary[]>;
  /** Adds a Whombat to the person's Whombat Link account (`/add`). */
  add?: () => void;
}

export interface HomeFrameAccount {
  /** Opens the account page; signs in first when the person isn't signed in (`signedIn` false). */
  onAccount: () => void;
  /** Signs out on this browser; null where there is nothing to sign out of. */
  onSignOut: (() => void) | null;
  signedIn: boolean;
  /** The person’s passkey connection and, when signed in, the account’s Whombat directory. */
  whombats?: HomeFrameWhombats | null;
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
