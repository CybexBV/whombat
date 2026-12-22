/**
 * How a Home page lets this browser in at the one Whombat the person picked as a home's assistant, with their passkey
 * (docs/decisions/product-apps.md). The touch is scoped to that one Whombat: no home and no other Whombat opens, and the
 * browser's own Whombat key (never its Home key) is the one let in. Afterwards the page opens again, so the app that
 * holds the person's Whombats opens the home and reads the new Whombat over its own session. Connecting picks nothing:
 * the person picks the Whombat with its own tap once it reads ready.
 */
import {
  type HomeAgentCandidate,
  type HomeAgentLinkKey,
  homeAgentLinkDirectory,
} from '@whombat/client/home-box-app';
import type { HomeAgentLinkProps } from '@whombat/client/home-box-app/react';
import {
  type ApplianceRegistry,
  type ApplianceSummary,
  PASSKEY_PREPARED_MS,
  type PersonalSignIn,
  type PersonalSignInScope,
  type PreparedPersonalSignIn,
  preparePersonalSignIn,
} from '@whombat/client/managed';
import { HOSTED_APP_RP_ID } from '@whombat/protocol/session';
import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ManagedEnvironment } from '../../managed/connect';
import { type EndpointKey, loadOrCreateEndpointKey } from '../../managed/keys';
import { webAuthnExists } from '../../managed/passkeyEnv';
import { PERSONAL_LIST } from '../../managed/personalPasskey';
import type { HomeFrameWhombats } from './frameAccount';
import { HOME_KEY_SLOT } from './ownHomesPeek';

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

/**
 * The account's list of Whombats for a home's assistant page, from every list the signed-in account has: its
 * organization's directory (`orgId`) and its Whombat Link list, where a personal account keeps its Whombats. Only a hint
 * of which Whombats there are: none opens, and none answers for the home until its own session says the person owns it.
 * Fails when any list it reads fails, so a list that broke never reads as an account without Whombats. Undefined where
 * the account has no list to read.
 */
export function webHomeAgentDirectory(
  control: Pick<ManagedEnvironment['control'], 'appliances' | 'linkAccount'>,
  orgId?: string | null,
): (() => Promise<readonly ApplianceSummary[]>) | undefined {
  const link = control.linkAccount?.bind(control);
  if (!orgId && !link) return undefined;
  return async () => {
    const [org, linked] = await Promise.all([
      orgId ? control.appliances(orgId) : [],
      link ? link().then((account) => homeAgentLinkDirectory(account.boxes)) : [],
    ]);
    return [...org, ...linked];
  };
}

/**
 * What the account site gives a home's pages for the person's Whombats (`HomeFrameAccount.whombats`): connecting the one
 * they picked with this browser's Whombat key, the passkey options fetched before the tap, the account's list where the
 * place has one, and adding a Whombat to the account.
 */
export function webHomeAgentWhombats(input: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  directory?: () => Promise<readonly ApplianceSummary[]>;
  add?: () => void;
}): HomeFrameWhombats {
  const { env, keyPair, registry } = input;
  return {
    endpoint: keyPair.peerId,
    async prepareHomeUnlock(box) {
      const [homeKey, { openAllWithPersonalPasskey }] = await Promise.all([
        loadOrCreateEndpointKey({ slot: HOME_KEY_SLOT }),
        import('../../managed/WebPersonalSignIn'),
      ]);
      const prepared = await preparePersonalSignIn(env.control, homeKey.peerId, HOSTED_APP_RP_ID);
      const at = Date.now();
      return async () => {
        const { result } = await openAllWithPersonalPasskey({
          env,
          keyPair,
          registry,
          homeKey,
          scope: { app: 'home', only: [box] },
          prepared: Date.now() - at < PASSKEY_PREPARED_MS ? prepared : null,
        });
        const outcome = result.outcomes.find((o) => o.homeBox && o.appliance === box);
        if (!outcome) return 'missing';
        return outcome.kind === 'refused' ? 'failed' : outcome.kind;
      };
    },
    connect: (scope, candidate, prepared) =>
      webHomeAgentConnect({ env, keyPair, registry, prepared: () => prepared })(scope, candidate),
    prepare: () => preparePersonalSignIn(env.control, keyPair.peerId, HOSTED_APP_RP_ID),
    ...(input.directory && { directory: input.directory }),
    ...(input.add && { add: input.add }),
  };
}

/**
 * The `connect` a home's assistant page gives `useHomeAgentLink`: the frame's, with the passkey's options fetched while
 * the page shows something to connect, so the prompt opens inside the tap. Undefined where this browser can't (no
 * frame, or no passkeys here): the page then shows no Connect. Signed in to the account or not: the touch itself is the
 * passkey's, and the page offers it only for a Whombat the kept signed list (or the account's list, as read) names.
 */
export function useWebHomeAgentConnect(
  frame: HomeFrameWhombats | null | undefined,
  active: boolean,
): HomeAgentLinkProps['connect'] {
  const frameRef = useRef(frame);
  frameRef.current = frame;
  const ready = useRef<{ ready: PreparedPersonalSignIn; at: number } | null>(null);
  const seq = useRef(0);
  const can = Boolean(frame) && webAuthnExists();
  const prepare = useCallback(() => {
    const f = frameRef.current;
    const n = ++seq.current;
    ready.current = null;
    if (!f?.prepare) return;
    f.prepare().then(
      (r) => {
        if (seq.current === n) ready.current = { ready: r, at: Date.now() };
      },
      () => {
        if (seq.current === n) ready.current = null;
      },
    );
  }, []);
  const endpoint = frame?.endpoint ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new endpoint fetches new options
  useEffect(() => {
    if (!can || !active) return;
    prepare();
    return () => {
      seq.current += 1;
      ready.current = null;
    };
  }, [can, active, endpoint, prepare]);
  return useMemo(() => {
    if (!can) return undefined;
    return async (scope: PersonalSignInScope, candidate: HomeAgentCandidate) => {
      const f = frameRef.current;
      if (!f) throw new Error('home_agent_frame');
      const cur = ready.current;
      ready.current = null;
      const prepared =
        cur && cur.ready.endpoint === f.endpoint && Date.now() - cur.at < PASSKEY_PREPARED_MS
          ? cur.ready
          : null;
      try {
        return await f.connect(scope, candidate, prepared);
      } finally {
        prepare();
      }
    };
  }, [can, prepare]);
}

const REOPEN_KEY = 'whombat:home-agent-reopen';
/** The note an older page kept, naming a Whombat to pick after it opened again: never read, only dropped. */
const OLD_CONNECTED_KEY = 'whombat:home-agent-connected';
/** A note older than this isn't picked up after the page opens again. */
const REOPEN_MS = 5 * 60_000;

function tabStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/**
 * This tab let this browser in at a Whombat on the person's tap and opens the page again: there the page for the same
 * home and person says how to pick it. It names no Whombat
 * and picks nothing; only the home and the person are kept, in this tab, for a few minutes.
 */
export function noteWebHomeAgentReopen(who: HomeAgentLinkKey, now: number = Date.now()): void {
  try {
    tabStorage()?.setItem(REOPEN_KEY, JSON.stringify({ home: who.home, person: who.person, at: now }));
  } catch {
    // Not kept: the person taps Look again themselves.
  }
}

/**
 * Whether this tab just connected a Whombat for this home and person, while that is fresh. Read once: a note for them
 * (or a stale one) is forgotten, and an older page's note naming a Whombat to pick is dropped unread.
 */
export function takeWebHomeAgentReopen(who: HomeAgentLinkKey, now: number = Date.now()): boolean {
  const store = tabStorage();
  try {
    store?.removeItem(OLD_CONNECTED_KEY);
    const raw = store?.getItem(REOPEN_KEY);
    if (!raw) return false;
    const v = JSON.parse(raw) as { home?: unknown; person?: unknown; at?: unknown };
    const fresh = typeof v.at === 'number' && now - v.at >= 0 && now - v.at < REOPEN_MS;
    const mine = v.home === who.home && v.person === who.person;
    if (!fresh || mine) store?.removeItem(REOPEN_KEY);
    return fresh && mine;
  } catch {
    try {
      store?.removeItem(REOPEN_KEY);
    } catch {
      // Nothing kept.
    }
    return false;
  }
}
