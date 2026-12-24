import { type QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import type { WhombatClient } from '../http/client';
import { connectRealtimeToQueryClient } from '../query/connect';
import { createQueries, type WhombatQueries } from '../query/options';
import type { Realtime } from '../realtime/realtime';
import type { CommandTracker } from '../session/commands';
import { type ApplianceSession, wentThrough } from '../session/types';

export interface WhombatContextValue {
  client: WhombatClient;
  /** Null when the app runs without a socket (tests, logged-out screens). */
  realtime: Realtime | null;
  queries: WhombatQueries;
  /** Durable command states of mutations started here (managed sessions, AP-14); null when not tracked. */
  commands: CommandTracker | null;
}

const WhombatContext = createContext<WhombatContextValue | null>(null);

export interface WhombatClientProviderProps {
  client: WhombatClient;
  realtime?: Realtime | null;
  /** Renders a `QueryClientProvider` too; omit when one is already above. */
  queryClient?: QueryClient;
  /** Open the socket while mounted (default true). */
  connect?: boolean;
  /** Track durable command states (sends show Sending… / Not confirmed yet). */
  commands?: CommandTracker | null;
  /**
   * Put realtime events and unknown answers into the query cache (default true). False for a second provider of the same
   * client and cache inside the first (one Whombat's rows among others'), so nothing is applied twice.
   */
  pipe?: boolean;
  children?: ReactNode;
}

/**
 * Provides the HTTP client, realtime client and query factories, and pipes realtime events into the
 * TanStack Query cache while mounted.
 */
export function WhombatClientProvider({
  client,
  realtime = null,
  queryClient,
  connect = true,
  commands = null,
  pipe = true,
  children,
}: WhombatClientProviderProps) {
  const value = useMemo(
    () => ({ client, realtime, queries: createQueries(client), commands }),
    [client, realtime, commands],
  );
  const inner = (
    <WhombatContext.Provider value={value}>
      {pipe ? (
        <>
          <RealtimeBridge realtime={realtime} connect={connect} />
          <WentThroughRefresh />
        </>
      ) : null}
      {children}
    </WhombatContext.Provider>
  );
  return queryClient ? <QueryClientProvider client={queryClient}>{inner}</QueryClientProvider> : inner;
}

function RealtimeBridge({ realtime, connect }: { realtime: Realtime | null; connect: boolean }) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!realtime) return;
    const off = connectRealtimeToQueryClient(realtime, qc);
    if (connect) realtime.connect();
    return () => {
      off();
      if (connect) realtime.disconnect();
    };
  }, [realtime, qc, connect]);
  return null;
}

/** Answers lost together (after a reconnect) arrive within this window: they make one refetch. */
const WENT_THROUGH_REFRESH_MS = 50;

/**
 * A mutation that went through but whose answer isn't kept (`wentThrough`, CT-195) changed something nobody saw:
 * refetch what is on screen (active queries; the rest are marked stale), AP-580 — once for a burst, not per mutation.
 */
function WentThroughRefresh() {
  const qc = useQueryClient();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = qc.getMutationCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'error' || !wentThrough(event.action.error))
        return;
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        void qc.invalidateQueries();
      }, WENT_THROUGH_REFRESH_MS);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [qc]);
  return null;
}

/** The Whombat client, realtime client and query factories. */
export function useWhombat(): WhombatContextValue {
  const value = useContext(WhombatContext);
  if (!value) throw new Error('useWhombat() must be used inside <WhombatClientProvider>');
  return value;
}

/**
 * The negotiated session protocol version (`welcome.version`), or null before the session opens or after it closes.
 * Keeps the last seen version across brief reconnects of the same session so controls don't flicker, and updates on
 * every new `welcome` (including after a box rolls back to an earlier release).
 */
export function useSessionProtocol(): ProtocolVersion | null {
  const value = useContext(WhombatContext);
  const session = value?.client.session ?? null;
  const remembered = useRef<{ session: ApplianceSession | null; protocol: ProtocolVersion | null }>({
    session: null,
    protocol: null,
  });
  if (remembered.current.session !== session) {
    remembered.current = { session, protocol: null };
  }
  const subscribe = useCallback(
    (change: () => void) => (session ? session.onState(change) : () => {}),
    [session],
  );
  const getSnapshot = useCallback(() => session?.state() ?? null, [session]);
  const state = useSyncExternalStore(subscribe, getSnapshot);
  if (state?.status === 'open') {
    remembered.current.protocol = state.info.protocol;
    return state.info.protocol;
  }
  if (state?.status === 'closed') {
    remembered.current.protocol = null;
    return null;
  }
  return remembered.current.protocol;
}

/**
 * Whether the Whombat is at a session minor, for what an older one would refuse. True without a session (a page its own
 * box serves, the fixture worlds): that is never older than the box.
 */
export function useBoxSpeaks(): (minor: number) => boolean {
  const protocol = useSessionProtocol();
  return useCallback((minor) => protocol === null || protocolAtLeast(protocol, minor), [protocol]);
}
