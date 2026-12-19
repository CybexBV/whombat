/**
 * How a Home page lets this browser in at the one Whombat the person picked as a home's assistant, with their passkey
 * (docs/decisions/product-apps.md). The touch is scoped to that one Whombat: no home and no other Whombat opens, and the
 * browser's own Whombat key (never its Home key) is the one let in. Afterwards the page opens again, so the app that
 * holds the person's Whombats opens the home and reads the new Whombat over its own session.
 */
import { type HomeAgentCandidate, homeAgentLinkDirectory } from '@whombat/client/home-box-app';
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
import type { EndpointKey } from '../../managed/keys';
import { webAuthnExists } from '../../managed/passkeyEnv';
import { PERSONAL_LIST } from '../../managed/personalPasskey';
import type { HomeFrameWhombats } from './frameAccount';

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
 * frame, nobody signed in, no passkeys here): the page then shows no Connect.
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

const CONNECTED_KEY = 'whombat:home-agent-connected';
/** A connect older than this isn't picked up after the page opens again: the person picks it themselves. */
const CONNECTED_MS = 5 * 60_000;

function tabStorage(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
}

/**
 * This tab just let this browser in at `appliance` for the home `box`: the page opens again, and the home's assistant
 * page picks that Whombat once it reads ready. Only the two keys are kept, in this tab, for a few minutes.
 */
export function noteWebHomeAgentConnected(box: string, appliance: string, now: number = Date.now()): void {
  try {
    tabStorage()?.setItem(CONNECTED_KEY, JSON.stringify({ box, appliance, at: now }));
  } catch {
    // Not kept: the person picks the Whombat themselves once it shows.
  }
}

/** The Whombat this tab just connected for `box`, while it is fresh; null otherwise. */
export function webHomeAgentConnected(box: string, now: number = Date.now()): string | null {
  try {
    const raw = tabStorage()?.getItem(CONNECTED_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { box?: unknown; appliance?: unknown; at?: unknown };
    const fresh = typeof v.at === 'number' && now - v.at >= 0 && now - v.at < CONNECTED_MS;
    if (!fresh) tabStorage()?.removeItem(CONNECTED_KEY);
    return fresh && v.box === box && typeof v.appliance === 'string' ? v.appliance : null;
  } catch {
    return null;
  }
}

/** The connect was picked up (or came to nothing): forget it. */
export function clearWebHomeAgentConnected(): void {
  try {
    tabStorage()?.removeItem(CONNECTED_KEY);
  } catch {
    // Nothing kept.
  }
}
