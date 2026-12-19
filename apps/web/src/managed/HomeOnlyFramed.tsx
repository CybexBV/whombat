/**
 * A home's own pages where this browser has no Whombat open, with what the account site gives them
 * (`features/homeBoxApp/frameAccount.ts`): the account page from the name's menu, and signing out when signed in.
 * Leaving a home goes to Whombat Home's own list (`/homebox/homes`).
 */
import {
  type HomeFrameAccount,
  HomeFrameAccountProvider,
  type HomeFrameWhombats,
} from '../features/homeBoxApp/frameAccount';
import {
  HOME_ACCOUNT_PATH,
  HOME_LIST_PATH,
  HOME_WELCOME_PATH,
  homeWelcomeFrom,
} from '../features/homeBoxApp/homeOnlyPath';
import { HomeOnlyApp } from './lazyManaged';

/**
 * What a home's menu offers on the account site: the account page, and `signOut` when someone is signed in; `whombats`
 * lets a home's assistant page connect the person's Whombat (`webHomeAgentWhombats`).
 */
export function siteHomeAccount(
  navigate: (to: string) => void,
  signOut?: () => void,
  whombats?: HomeFrameWhombats | null,
): HomeFrameAccount {
  return {
    signedIn: Boolean(signOut),
    onAccount: () => {
      const welcome = homeWelcomeFrom(window.location.pathname);
      navigate(!signOut && welcome !== HOME_WELCOME_PATH ? welcome : '/account');
    },
    onSignOut: signOut ?? null,
    ...(whombats && { whombats }),
  };
}

/**
 * What a home's menu offers where Whombat Home stands on its own: the account opened from Home (its way back leads
 * here), or Home's own welcome to sign in.
 */
function homeOnlyAccount(
  navigate: (to: string) => void,
  signOut?: () => void,
  whombats?: HomeFrameWhombats | null,
): HomeFrameAccount {
  return {
    signedIn: Boolean(signOut),
    onAccount: () => navigate(signOut ? HOME_ACCOUNT_PATH : homeWelcomeFrom(window.location.pathname)),
    onSignOut: signOut ?? null,
    ...(whombats && { whombats }),
  };
}

export function HomeOnlyFramed({
  navigate,
  signOut,
  onLeave,
  pushVapidKey,
  whombats,
}: {
  navigate: (to: string) => void;
  /** Signs out of the account; absent when nobody is signed in (the menu offers signing in). */
  signOut?: () => void;
  /** The passkey connection for this browser, with an account directory only when signed in. */
  whombats?: HomeFrameWhombats | null;
  /** Leaves the home's pages; to Whombat Home's list of homes by default. */
  onLeave?: () => void;
  pushVapidKey?: () => Promise<string | null>;
}) {
  return (
    <HomeFrameAccountProvider value={homeOnlyAccount(navigate, signOut, whombats)}>
      <HomeOnlyApp
        onLeave={onLeave ?? (() => navigate(HOME_LIST_PATH))}
        {...(pushVapidKey && { pushVapidKey })}
      />
    </HomeFrameAccountProvider>
  );
}
