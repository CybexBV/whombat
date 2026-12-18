/**
 * The open burrow: bootstrap (me, principals, sidebar, preferences), realtime topics, the viewer's time
 * zone and the app clock. Screens read it with `useBurrow()` and build view models with `useViewContext()`.
 *
 * Every new message and read marker changes the bootstrap (its sidebar), so it has a context of its own (AP-900): who is
 * in the burrow, the viewer, the time zone and the clock (`useBurrowBase()`) change only when they do, and so does
 * `useViewContext()`; `now` moves in 15-second steps from one shared timer (`lib/now`).
 *
 * It also says which character the Whombat's agent looks like (`AgentLookProvider`), so every picture of the agent on
 * its screens, and on another Whombat's rows given again with `BurrowContextsProvider`, is drawn in that look.
 */

import { AgentLookProvider } from '@whombat/avatars/look-context';
import { useBootstrap, useChannelPeople, useSubscription } from '@whombat/client/react';
import { agentLookOf, type Bootstrap, type Decider } from '@whombat/core';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import { useI18n } from '../i18n';
import { createNowStore, type NowStore } from '../lib/now';
import { deviceTimeZone, resolveTimeZone } from '../lib/time';
import type { AppMode } from './config';
import { withChannelPeople } from './memberApp';
import { type People, peopleFrom, type ViewContext, viewerOf } from './people';

export interface BurrowContextValue {
  slug: string;
  mode: AppMode;
  bootstrap: Bootstrap;
  people: People;
  viewer: Decider;
  timeZone: string;
  /** The app clock (real against a server; the fixture world runs from 11:22 on 23 September 2026). */
  clock: () => Date;
}

/** The burrow without its bootstrap: what doesn't change with every message (AP-900). */
export interface BurrowBase extends Omit<BurrowContextValue, 'bootstrap'> {
  /** The viewer as the bootstrap has them (the same object until they change). */
  me: Bootstrap['me'];
  /** The bootstrap as it is now, for an event handler (a tap) that needs it; reading it doesn't subscribe. */
  currentBootstrap: () => Bootstrap;
}

const BaseContext = createContext<BurrowBase | null>(null);
const BootstrapContext = createContext<Bootstrap | null>(null);
const NowContext = createContext<NowStore | null>(null);

export interface BurrowProviderProps {
  slug: string;
  mode: AppMode;
  clock: () => Date;
  /** Shown while the bootstrap loads or after it failed. */
  renderState: (state: { error: Error | null; retry: () => void }) => ReactNode;
  /**
   * A member's (members-channels.md): their session can't ask for the bootstrap, so it is made from `me.get` and
   * the channels' people (`memberBootstrap`), cached and given here; undefined while those load.
   */
  member?: { bootstrap: Bootstrap | undefined; error: Error | null; retry: () => void } | null;
  children: ReactNode;
}

export function BurrowProvider({
  slug,
  mode,
  clock,
  renderState,
  member = null,
  children,
}: BurrowProviderProps) {
  // A member's is the cached one `MemberBurrow` keeps: never asked for, but changed by the live updates as the owner's.
  const query = useBootstrap({ params: { burrow: slug } }, member ? { enabled: false } : undefined);
  const bootstrap = member ? (member.bootstrap ? (query.data ?? member.bootstrap) : undefined) : query.data;
  useSubscription(bootstrap?.realtime.topics);
  // The members of the channels (shared-whombat rooms): their messages have their name and face. A Whombat from
  // before members doesn't answer it, and then nobody is added.
  const channelPeople = useChannelPeople(member ? null : slug).data?.people;

  // Each from its own part of the bootstrap (the cache keeps unchanged parts the same objects), AP-900.
  const ownPrincipals = bootstrap?.principals;
  const burrowId = bootstrap?.burrow.id;
  const principals = useMemo(
    () =>
      ownPrincipals && burrowId
        ? withChannelPeople(ownPrincipals, channelPeople, burrowId, new Date(0).toISOString())
        : undefined,
    [ownPrincipals, channelPeople, burrowId],
  );
  const { rawLocale } = useI18n();
  const people = useMemo(
    () => (principals ? peopleFrom(principals, rawLocale) : null),
    [principals, rawLocale],
  );
  const me = bootstrap?.me;
  const viewer = useMemo(() => (me ? viewerOf({ me }) : null), [me]);
  // The device's zone is the last resort: asked (a new `Intl.DateTimeFormat`) only when the others change (AP-913).
  const preferredZone = bootstrap?.preferences.timeZone;
  const burrowZone = bootstrap?.burrow.timeZone;
  const timeZone = useMemo(
    () => resolveTimeZone([preferredZone, burrowZone, deviceTimeZone()]),
    [preferredZone, burrowZone],
  );
  const latest = useRef(bootstrap);
  latest.current = bootstrap;
  const currentBootstrap = useCallback(() => {
    if (!latest.current) throw new Error('The bootstrap is not loaded');
    return latest.current;
  }, []);
  const base = useMemo<BurrowBase | null>(
    () =>
      people && viewer && me ? { slug, mode, people, viewer, me, timeZone, clock, currentBootstrap } : null,
    [slug, mode, people, viewer, me, timeZone, clock, currentBootstrap],
  );
  const now = useMemo(() => createNowStore(clock), [clock]);

  if (!base || !bootstrap)
    return (
      <>
        {renderState(
          member
            ? { error: member.error, retry: member.retry }
            : { error: query.error, retry: () => void query.refetch() },
        )}
      </>
    );
  return (
    <NowContext.Provider value={now}>
      <BaseContext.Provider value={base}>
        <BootstrapContext.Provider value={bootstrap}>
          <AgentLookProvider value={agentLookOf(base.people.agent)}>{children}</AgentLookProvider>
        </BootstrapContext.Provider>
      </BaseContext.Provider>
    </NowContext.Provider>
  );
}

/** What a `BurrowProvider` gives its screens, taken whole so it can be given again somewhere else. */
export interface BurrowContexts {
  base: BurrowBase;
  bootstrap: Bootstrap;
  now: NowStore;
}

/**
 * The burrow as the provider above gives it, for one place that draws another Whombat's rows among this one's (All
 * Whombats): read once where that Whombat's provider is, given again around each of its rows.
 */
export function useBurrowContexts(): BurrowContexts {
  const base = useBurrowBase();
  const bootstrap = useContext(BootstrapContext);
  const now = useContext(NowContext);
  if (!bootstrap || !now) throw new Error('useBurrowContexts() must be used inside <BurrowProvider>');
  return useMemo(() => ({ base, bootstrap, now }), [base, bootstrap, now]);
}

/**
 * Gives a burrow read with `useBurrowContexts` again: no reads or subscriptions of its own. Its agent's look comes with
 * it, so another Whombat's rows draw that Whombat's agent.
 */
export function BurrowContextsProvider({ value, children }: { value: BurrowContexts; children: ReactNode }) {
  return (
    <NowContext.Provider value={value.now}>
      <BaseContext.Provider value={value.base}>
        <BootstrapContext.Provider value={value.bootstrap}>
          <AgentLookProvider value={agentLookOf(value.base.people.agent)}>{children}</AgentLookProvider>
        </BootstrapContext.Provider>
      </BaseContext.Provider>
    </NowContext.Provider>
  );
}

/** Everything but the bootstrap; doesn't re-render with every message (AP-900). */
export function useBurrowBase(): BurrowBase {
  const value = useContext(BaseContext);
  if (!value) throw new Error('useBurrowBase() must be used inside <BurrowProvider>');
  return value;
}

/** The Whombat's agent, or null outside a burrow (a part that also shows before one is open). */
export function useBurrowAgent(): BurrowBase['people']['agent'] | null {
  return useContext(BaseContext)?.people.agent ?? null;
}

/** The burrow with its bootstrap; re-renders whenever the bootstrap changes (every new message does). */
export function useBurrow(): BurrowContextValue {
  const base = useBurrowBase();
  const bootstrap = useContext(BootstrapContext);
  if (!bootstrap) throw new Error('useBurrow() must be used inside <BurrowProvider>');
  return useMemo(() => ({ ...base, bootstrap }), [base, bootstrap]);
}

/** The time zone the burrow's times read in, or null outside a burrow (a Home part that also shows without one). */
export function useBurrowTimeZone(): string | null {
  return useContext(BaseContext)?.timeZone ?? null;
}

/** The Whombat's own name (its burrow's), or null outside a burrow. */
export function useBurrowName(): string | null {
  return useContext(BootstrapContext)?.burrow.name ?? null;
}

/**
 * The app clock for time labels: the same `Date` until it moves, every 15 seconds, for every reader at once
 * (`lib/now`, AP-900).
 */
export function useNow(): Date {
  const store = useContext(NowContext);
  if (!store) throw new Error('useNow() must be used inside <BurrowProvider>');
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** The shared clock store itself, for code that reads `now` when it builds something instead of following it. */
export function useNowStore(): NowStore {
  const store = useContext(NowContext);
  if (!store) throw new Error('useNowStore() must be used inside <BurrowProvider>');
  return store;
}

const NO_SUBSCRIPTION = () => () => {};
const always = () => true;

/**
 * A label read from the shared `now`: the caller re-renders only when the label changes, not at every 15-second step
 * (a row's “just now” turns into its time once; “Last reply 12 min ago” once a minute). While `follows` says no, it
 * reads the label without listening to the clock (a label that can't change any more).
 */
export function useNowLabel<T extends string | null>(
  read: (now: Date) => T,
  follows: (now: Date) => boolean = always,
): T {
  const store = useNowStore();
  const live = follows(store.get());
  const snapshot = () => read(store.get());
  return useSyncExternalStore(live ? store.subscribe : NO_SUBSCRIPTION, snapshot, snapshot);
}

/** Everything the pure view models need: people, viewer, now and the time zone. */
export function useViewContext(): ViewContext {
  const { people, viewer, timeZone } = useBurrowBase();
  const now = useNow();
  const { rawLocale } = useI18n();
  return useMemo(
    () => ({ people, viewer, now, timeZone, locale: rawLocale }),
    [people, viewer, now, timeZone, rawLocale],
  );
}
