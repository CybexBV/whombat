/**
 * A home's own pages where this browser has no Whombat open, with what the account site gives them
 * (`features/homeBoxApp/frameAccount.ts`): the account page from the name's menu, and signing out when signed in.
 */
import { type HomeFrameAccount, HomeFrameAccountProvider } from '../features/homeBoxApp/frameAccount';
import { HomeOnlyApp } from './lazyManaged';

/** What a home's menu offers on the account site: the account page, and `signOut` when someone is signed in. */
export function siteHomeAccount(navigate: (to: string) => void, signOut?: () => void): HomeFrameAccount {
  return { signedIn: Boolean(signOut), onAccount: () => navigate('/account'), onSignOut: signOut ?? null };
}

export function HomeOnlyFramed({
  navigate,
  signOut,
  onLeave,
  pushVapidKey,
}: {
  navigate: (to: string) => void;
  /** Signs out of the account; absent when nobody is signed in (the menu offers signing in). */
  signOut?: () => void;
  /** Leaves the home's pages; to `/` by default. */
  onLeave?: () => void;
  pushVapidKey?: () => Promise<string | null>;
}) {
  return (
    <HomeFrameAccountProvider value={siteHomeAccount(navigate, signOut)}>
      <HomeOnlyApp onLeave={onLeave ?? (() => navigate('/'))} {...(pushVapidKey && { pushVapidKey })} />
    </HomeFrameAccountProvider>
  );
}
