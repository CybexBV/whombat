/**
 * Another Whombat's rows among the open one's (All Whombats): what they read, write and open is that Whombat's.
 *
 * `ForeignScope` gives a Whombat the phone doesn't have open its own reads (the pool's session and client, a cache of
 * its own, its burrow), once, for the lists that gather its rows. `RowScope` gives each of its rows the same again,
 * without reads or subscriptions of its own, so the phone's real row components work as they do on that Whombat: a
 * button answers there. A row that goes to a screen makes that Whombat the open one and the screen opens there
 * (`ForeignNavigation`, `hop`), so its pages are never drawn with another Whombat's data.
 */
import { NavigationContext, useNavigation } from '@react-navigation/native';
import { type QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import type { WhombatClient } from '@whombat/client';
import { fingerprintOf, WHATS_NEW_PATH } from '@whombat/client/managed';
import { useMe, useWhombat, WhombatClientProvider } from '@whombat/client/react';
import { createContext, type ReactNode, useCallback, useContext, useMemo } from 'react';
import {
  type BurrowContexts,
  BurrowContextsProvider,
  BurrowProvider,
  useBurrowContexts,
} from '../data/BurrowProvider';
import { MemberBurrow } from '../data/MemberBurrow';
import { roleOfMe } from '../data/memberApp';
import { RoleContext, type RoleView, useRole } from '../data/role';
import { UI_ORIGINS } from '../managed/config';
import { ManagedContext, type ManagedContextValue, useManaged } from '../managed/context';
import { openHref } from '../navigation/hooks';
import { APP_SCHEME, appScreenUrlForPath, financeWebUrl } from '../navigation/routes';
import { type ScopeParts, useAllWhombats } from './host';
import { type HopRoute, type HopTarget, hopOf, routeOfAction, routeOfCall } from './model';

const REAL_CLOCK = () => new Date();
const NOTHING = () => null;

type Hop = (target: HopTarget) => void;

/** Set around another Whombat's rows: where a tap there goes (that Whombat opens first). Null on the open Whombat. */
const HopContext = createContext<Hop | null>(null);

export function useForeignHop(): Hop | null {
  return useContext(HopContext);
}

/** A menu or tap can outlive the session that drew its row. Never use a new viewer's permissions for it. */
export function sessionStillOpen(managed: ManagedContextValue | null, device: string) {
  if (managed?.applianceId !== device || managed.connection.status !== 'open') return false;
  const { info } = managed.connection;
  const now = managed.session.state();
  return (
    now.status === 'open' &&
    !!info.account &&
    now.info.account?.id === info.account.id &&
    now.info.appliance.id === info.appliance.id &&
    now.info.endpointId === info.endpointId &&
    now.info.authzGeneration === info.authzGeneration
  );
}

/**
 * Opens an app path (`openHref`) on the Whombat a row belongs to: another Whombat's opens there; What's new and that
 * Whombat's Finance go to the browser.
 */
export function openHrefOn(hop: Hop | null, href: string): boolean {
  if (!hop || href === WHATS_NEW_PATH || financeWebUrl(href, UI_ORIGINS[0] ?? 'https://app.whombat.com'))
    return openHref(href, { elsewhere: !!hop });
  hop({ url: appScreenUrlForPath(href) ?? `${APP_SCHEME}://connected` });
  return true;
}

/** The managed context of another Whombat: its session and name; the phone's own parts (push, taps, links) stay. */
function foreignManaged(
  base: ManagedContextValue,
  parts: ScopeParts,
  name: string,
): ManagedContextValue | null {
  const connection = parts.session.state();
  if (connection.status !== 'open') return null;
  // What would change the open Whombat's record (its address, name, purpose, its agent, a kit) has no place here.
  const {
    onKit: _kit,
    onBringBack: _back,
    ownAddressSeen: _own,
    nameSeen: _name,
    purposeSeen: _purpose,
    agentSeen: _agent,
    keepAgentName: _kept,
    ...rest
  } = base;
  return {
    ...rest,
    session: parts.session,
    connection,
    applianceId: parts.device,
    visit: null,
    applianceName: name,
    applianceFingerprint: fingerprintOf(parts.appliance.peerId),
    appliancePeerId: parts.appliance.peerId,
    cacheScope: parts.cacheScope,
  };
}

/**
 * Navigation for another Whombat's rows: going to a screen hops there (that Whombat opens, then the screen); going back,
 * params and listeners are the tab's own.
 */
function ForeignNavigation({ hop, children }: { hop: Hop; children: ReactNode }) {
  const base = useNavigation();
  const value = useMemo(() => {
    const go = (route: HopRoute | null) => {
      if (route) hop(hopOf(route));
    };
    return new Proxy(base as object, {
      get(target, prop, receiver) {
        switch (prop) {
          case 'navigate':
          case 'navigateDeprecated':
          case 'push':
          case 'replace':
          case 'popTo':
            return (a: unknown, b?: unknown) => go(routeOfCall(a, b));
          case 'dispatch':
            return (action: unknown) => {
              const nav = target as { getState(): unknown; dispatch(a: unknown): void };
              const resolved = typeof action === 'function' ? action(nav.getState()) : action;
              const route = routeOfAction(resolved);
              if (route) go(route);
              else nav.dispatch(resolved);
            };
          default: {
            const v = Reflect.get(target, prop, receiver);
            return typeof v === 'function' ? v.bind(target) : v;
          }
        }
      },
    });
  }, [base, hop]);
  return <NavigationContext.Provider value={value as never}>{children}</NavigationContext.Provider>;
}

/**
 * Another Whombat's reads, for the lists of All Whombats: its pooled session and client with its live updates, its
 * own cache and its burrow. Nothing is drawn until its burrow is read.
 */
export function ForeignScope({
  device,
  slug,
  name,
  member = false,
  children,
}: {
  device: string;
  slug: string;
  name: string;
  member?: boolean;
  children: ReactNode;
}) {
  const all = useAllWhombats();
  const parts = all?.scopeOf(device) ?? null;
  const base = useManaged();
  const managed = useMemo(
    () => (base && parts ? foreignManaged(base, parts, name) : null),
    [base, parts, name],
  );
  const hop = useCallback<Hop>(
    (target) => {
      if (sessionStillOpen(managed, device)) all?.hop(device, target);
    },
    [all, device, managed],
  );
  if (!parts || !managed) return null;
  return (
    <QueryClientProvider key={parts.cacheScope} client={parts.queryClient}>
      <WhombatClientProvider client={parts.client} realtime={parts.realtime}>
        <ManagedContext.Provider value={managed}>
          <ForeignBurrow slug={slug} member={member}>
            <HopContext.Provider value={hop}>
              <ForeignNavigation hop={hop}>{children}</ForeignNavigation>
            </HopContext.Provider>
          </ForeignBurrow>
        </ManagedContext.Provider>
      </WhombatClientProvider>
    </QueryClientProvider>
  );
}

/** Recheck the pool's role on this session before mounting any owner reads. A member only needs channel data. */
function ForeignBurrow({ slug, member, children }: { slug: string; member: boolean; children: ReactNode }) {
  const me = useMe({});
  const membership = me.data?.memberships.find((m) => m.burrowSlug === slug);
  const role = useMemo(() => roleOfMe(me.data, slug), [me.data, slug]);
  const connection = useManaged()?.connection;
  if (
    !membership ||
    !me.data ||
    me.error ||
    connection?.status !== 'open' ||
    connection.info.account?.id !== me.data.account.id ||
    (role.role === 'member') !== member
  )
    return null;
  return (
    <RoleContext.Provider value={role}>
      {member ? (
        <MemberBurrow me={me.data} membership={membership} clock={REAL_CLOCK} renderState={NOTHING}>
          {children}
        </MemberBurrow>
      ) : (
        <BurrowProvider slug={slug} mode="managed" clock={REAL_CLOCK} renderState={NOTHING}>
          {children}
        </BurrowProvider>
      )}
    </RoleContext.Provider>
  );
}

/** What a row of another Whombat needs around it, read once where that Whombat's `ForeignScope` is. */
export interface ScopeValue {
  device: string;
  queryClient: QueryClient;
  client: WhombatClient;
  burrow: BurrowContexts;
  managed: ManagedContextValue | null;
  role: RoleView;
  hop: Hop;
}

/** Inside a `ForeignScope`: its parts, for `RowScope`. Null on the open Whombat (its own providers are everywhere). */
export function useScopeValue(device: string): ScopeValue | null {
  const queryClient = useQueryClient();
  const { client } = useWhombat();
  const burrow = useBurrowContexts();
  const managed = useManaged();
  const role = useRole();
  const hop = useForeignHop();
  return useMemo(
    () => (hop ? { device, queryClient, client, burrow, managed, role, hop } : null),
    [device, queryClient, client, burrow, managed, role, hop],
  );
}

/**
 * One row of another Whombat in a list of All Whombats: that Whombat's client, cache, burrow and navigation around it,
 * with no reads of their own. The open Whombat's rows (`scope` null) need nothing: its providers are around the list.
 */
export function RowScope({ scope, children }: { scope: ScopeValue | null; children: ReactNode }) {
  if (!scope) return <>{children}</>;
  return (
    <QueryClientProvider client={scope.queryClient}>
      <WhombatClientProvider client={scope.client} realtime={null} connect={false}>
        <ManagedContext.Provider value={scope.managed}>
          <RoleContext.Provider value={scope.role}>
            <BurrowContextsProvider value={scope.burrow}>
              <HopContext.Provider value={scope.hop}>
                <ForeignNavigation hop={scope.hop}>{children}</ForeignNavigation>
              </HopContext.Provider>
            </BurrowContextsProvider>
          </RoleContext.Provider>
        </ManagedContext.Provider>
      </WhombatClientProvider>
    </QueryClientProvider>
  );
}
