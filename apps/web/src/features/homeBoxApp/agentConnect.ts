/**
 * How a Home page lets this browser in at the one Whombat the person picked as a home's assistant, with their passkey
 * (docs/decisions/product-apps.md). The touch is scoped to that one Whombat: no home and no other Whombat opens, and the
 * browser's own Whombat key (never its Home key) is the one let in. Afterwards the page opens again, so the app that
 * holds the person's Whombats opens the home and reads the new Whombat over its own session.
 */
import type { HomeAgentCandidate } from '@whombat/client/home-box-app';
import type {
  ApplianceRegistry,
  PersonalSignIn,
  PersonalSignInScope,
  PreparedPersonalSignIn,
} from '@whombat/client/managed';
import type { ManagedEnvironment } from '../../managed/connect';
import type { EndpointKey } from '../../managed/keys';
import { PERSONAL_LIST } from '../../managed/personalPasskey';

/** The signed passkey list this browser keeps, for finding the person's Whombats it holds no session with. */
export function webHomeAgentPasskeyList() {
  return PERSONAL_LIST.get();
}

/**
 * The `connect` of `useHomeAgentLink` on the web: one passkey touch through the account, scoped to the picked Whombat
 * (`homeAgentConnectScope`), with this browser's Whombat key. The sign-in keeps what opened in the browser's list of
 * Whombats, as every passkey sign-in does. Throws as the sign-in does (`PasskeyCancelled` when the person closed it).
 */
export function webHomeAgentConnect(input: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  /** Options fetched before the tap, so the passkey prompt opens inside it. */
  prepared?: () => PreparedPersonalSignIn | null;
}): (scope: PersonalSignInScope, candidate: HomeAgentCandidate) => Promise<PersonalSignIn> {
  return async (scope) => {
    // Only a scope that names exactly one box: anything wider would open more than the person picked.
    if (scope.only?.length !== 1 || scope.integration?.length !== 1 || scope.only[0] !== scope.integration[0])
      throw new Error('home_agent_scope');
    const { openAllWithPersonalPasskey } = await import('../../managed/WebPersonalSignIn');
    const prepared = input.prepared?.() ?? null;
    const { result } = await openAllWithPersonalPasskey({
      env: input.env,
      keyPair: input.keyPair,
      registry: input.registry,
      prepared,
      scope,
    });
    return result;
  };
}

/** After connecting: open this page again, so the app holding the person's Whombats opens the home. */
export function webHomeAgentReopen(): void {
  if (typeof window !== 'undefined') window.location.reload();
}
