/** The same signed-in directory on web and phone. No review or search is kept in the Home start cache. */
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { HOME_BRING_MINOR, type HomeRole, roleMay } from '@whombat/home-api/v2';
import { useEffect, useMemo, useRef, useState } from 'react';
import { QUERY_ROOT } from '../query/keys';
import type { HomeConnection, HomeConnectionState } from './connection';
import {
  type ConnectorDirectoryCategory,
  type ConnectorDirectoryData,
  type ConnectorDirectoryDestination,
  type ConnectorDirectoryIntent,
  type ConnectorDirectoryWords,
  connectorDirectoryQuestion,
  connectorDirectoryView,
  readConnectorDirectory,
  validateConnectorDirectoryDraft,
} from './connectorDirectory';
import { directorySession } from './connectorDirectoryRead';
import type { HomeConnectorDraft } from './homeQuestion';
import { homeAppQueryKey, useHomeConnectionState } from './reactBase';

export interface ConnectorDirectoryHome {
  box: string;
  connection: HomeConnection;
  role: HomeRole | null;
}

export function invalidateConnectorDirectory(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'connectors.directory' }] });
}

type Access = keyof ConnectorDirectoryWords['access'];

export function directoryScope(
  box: string | undefined,
  connection: HomeConnection | null,
  role: HomeRole | null,
  open: HomeConnectionState,
) {
  const session = connection?.session();
  const first = session?.state();
  if (
    !connection ||
    !session ||
    session.box !== box ||
    connection.box !== box ||
    open.phase !== 'open' ||
    first?.state !== 'open' ||
    open.you.person !== first.you.person ||
    first.api.major !== 2 ||
    open.api.major !== 2 ||
    open.api.minor !== first.api.minor ||
    open.route !== first.route ||
    !role ||
    role !== open.you.role ||
    first.you.role !== role ||
    !roleMay(role, 'admin')
  )
    return null;
  const current = () => {
    const now = session.state();
    return (
      connection.session() === session &&
      connection.state() === open &&
      now.state === 'open' &&
      now.you.person === first.you.person &&
      now.you.role === role &&
      now.route === first.route &&
      now.way === first.way &&
      now.api.major === 2 &&
      now.api.minor === first.api.minor
    );
  };
  return { connection, session, current, key: directorySession(session) };
}
type Scope = NonNullable<ReturnType<typeof directoryScope>>;

function useDraft(
  scope: Scope | null,
  draft: HomeConnectorDraft | null,
  locale: string | null | undefined,
  data: ConnectorDirectoryData | null,
  now: number,
) {
  // A change elsewhere must retire the old suggestion while its new target is checked.
  const review = useMemo(
    () => (scope && draft && data ? { scope, draft, locale, data, now } : null),
    [scope, draft, locale, data, now],
  );
  const [checked, set] = useState<{
    review: typeof review;
    result: ConnectorDirectoryDestination | null;
  } | null>(null);
  useEffect(() => {
    if (!review) {
      set(null);
      return;
    }
    let live = true;
    const { scope, draft, locale } = review;
    const current = () => live && scope.current();
    void validateConnectorDirectoryDraft(scope.connection, draft, current, locale).then((result) => {
      if (current()) set({ review, result });
    });
    return () => {
      live = false;
    };
  }, [review]);
  const ready = review && checked?.review === review;
  return {
    suggestion: ready ? checked.result : null,
    checkingDraft: !!review && !ready,
    staleDraft: !!ready && !checked.result,
  };
}

function useScan(scope: Scope | null, qc: QueryClient, enabled: boolean) {
  const running = useRef<Scope | null>(null);
  const mounted = useRef<Scope | null>(null);
  useEffect(() => {
    mounted.current = scope;
    return () => {
      mounted.current = null;
    };
  }, [scope]);
  const [status, set] = useState<{ scope: Scope; failed: boolean } | null>(null);
  const scanning = !!status && status.scope === scope && !status.failed;
  /** `family`: look for what one connector reads. From 2.62 Home then also asks that maker's own question. */
  async function scan(family?: string) {
    if (!enabled || !scope?.current() || mounted.current !== scope || running.current === scope) return;
    running.current = scope;
    set({ scope, failed: false });
    const open = scope.session.state();
    const minor = open.state === 'open' ? open.api.minor : 0;
    try {
      await scope.session.call('discovery.scan', {
        ...(family && minor >= HOME_BRING_MINOR && { family }),
      });
      if (!scope.current()) return;
      await Promise.all([
        invalidateConnectorDirectory(qc),
        qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'discovery' }] }),
      ]);
      if (scope.current() && mounted.current === scope) set(null);
    } catch {
      if (scope.current() && mounted.current === scope) set({ scope, failed: true });
    } finally {
      if (running.current === scope) running.current = null;
    }
  }
  return { scan, scanning, scanFailed: !!status && status.scope === scope && status.failed };
}

/** Pass null when hidden. The web handoff is tied to this visit and disappears with either session. */
export function useConnectorDirectory(
  here: ConnectorDirectoryHome | null,
  locale?: string | null,
  draft: HomeConnectorDraft | null = null,
) {
  const box = here?.box;
  const connection = here?.connection ?? null;
  const open = useHomeConnectionState(connection);
  const role = here?.role ?? null;
  const scope = useMemo(() => directoryScope(box, connection, role, open), [box, connection, role, open]);
  const qc = useQueryClient();
  const read = useQuery({
    queryKey: homeAppQueryKey('connectors.directory', { session: scope?.key, role }),
    enabled: !!scope,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    queryFn: ({ signal }) => {
      if (!scope?.current()) throw new Error('Home session ended');
      return readConnectorDirectory(scope.session, () => !signal.aborted && scope.current());
    },
  });
  const access: Access = !scope
    ? open.phase === 'open'
      ? 'forbidden'
      : 'offline'
    : read.isError
      ? 'failed'
      : read.data
        ? 'ready'
        : 'loading';
  const data = access === 'ready' ? (read.data ?? null) : null;
  const [now, setNow] = useState(Date.now);
  const handoff = useDraft(scope, draft, locale, data, now);
  const [filter, setFilter] = useState<{
    session: number;
    query: string;
    category: ConnectorDirectoryCategory;
  } | null>(null);
  const session = scope?.key ?? 0;
  const hint = handoff.suggestion?.kind === 'search' ? handoff.suggestion.query : '';
  const query = filter?.session === session ? filter.query : hint;
  const category = filter?.session === session ? filter.category : 'all';
  const view = useMemo(
    () => connectorDirectoryView(data, { locale, query, category, now: Math.max(now, Date.now()) }),
    [data, locale, query, category, now],
  );
  const { scan, scanning, scanFailed } = useScan(scope, qc, view.canScan && !view.scanning);
  const expires = Math.min(...view.families.flatMap((f) => f.pending.map((p) => Date.parse(p.expires))));
  useEffect(() => {
    if (!scope || !Number.isFinite(expires)) return;
    const timer = setTimeout(
      () => {
        setNow(Date.now());
        if (scope.current()) void invalidateConnectorDirectory(qc);
      },
      Math.max(0, expires - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [scope, qc, expires]);
  useEffect(
    () =>
      scope?.connection.onLive((event) => {
        if (
          scope.current() &&
          (event.type === 'read_again' ||
            event.message.kind === 'zigbee_joined' ||
            event.message.kind === 'zigbee_left' ||
            (event.message.kind === 'changed' &&
              event.message.what.some((kind) =>
                ['settings', 'devices', 'health', 'connectors', 'discovery', 'you'].includes(kind),
              )))
        )
          void invalidateConnectorDirectory(qc);
      }),
    [scope, qc],
  );

  return {
    ...view,
    ...handoff,
    access,
    query,
    category,
    scan,
    scanFailed,
    refreshing: read.isFetching,
    scanning: scanning || view.scanning,
    refresh: () => {
      if (scope?.current()) void read.refetch();
    },
    setQuery: (query: string) =>
      setFilter((previous) => ({
        session,
        query,
        category: previous?.session === session ? previous.category : category,
      })),
    setCategory: (category: ConnectorDirectoryCategory) =>
      setFilter((previous) => ({
        session,
        query: previous?.session === session ? previous.query : query,
        category,
      })),
    question: (familyId: string, intent: ConnectorDirectoryIntent) => {
      if (
        !scope?.current() ||
        !data?.directory ||
        data.route === 'whombat' ||
        !data.directory.families.some((f) => f.id === familyId)
      )
        return null;
      return connectorDirectoryQuestion(scope.connection, intent, familyId, query, locale);
    },
  };
}

export type ConnectorDirectory = ReturnType<typeof useConnectorDirectory>;
