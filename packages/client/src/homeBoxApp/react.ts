/**
 * A shared Home box in React (docs/decisions/home.md): the connection's state, its live messages into the cache, and
 * People's reads and changes. Each Home box's screens keep their own query cache, so nothing of one home shows on
 * another's pages and leaving the Home box drops all of it. Works in React DOM and React Native.
 */
import { QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomeCallInput, HomeCallName, HomeCallOutput } from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import type { HomeConnection, HomeConnectionState } from './connection';
import { applyHomeLiveEvent } from './live';

/** The cache key of a Home call: the same shape the Home screens' reads use, in the Home box's own cache. */
export function homeAppQueryKey<N extends HomeCallName>(
  call: N,
  input: Record<string, unknown> = {},
): readonly [typeof QUERY_ROOT, 'homeBox', { readonly call: N }, Record<string, unknown>] {
  return [QUERY_ROOT, 'homeBox', { call }, input] as const;
}

/** A query cache for one Home box's screens; made once per Home box and dropped with them. */
export function makeHomeBoxQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 30_000, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
}

/** One query cache per Home box, made synchronously when the box changes so new pages never read the old box's cache. */
export function useHomeBoxQueryClient(box: string): QueryClient {
  const heldRef = useRef<{ box: string; client: QueryClient } | null>(null);
  if (!heldRef.current || heldRef.current.box !== box) {
    heldRef.current = { box, client: makeHomeBoxQueryClient() };
  }
  const client = heldRef.current.client;
  useEffect(() => () => client.clear(), [client]);
  return client;
}

const CONNECTING: HomeConnectionState = { phase: 'connecting' };

/** The connection's state, kept current. */
export function useHomeConnectionState(connection: HomeConnection | null): HomeConnectionState {
  const subscribe = useCallback(
    (listener: () => void) => connection?.subscribe(listener) ?? (() => {}),
    [connection],
  );
  const getSnapshot = useCallback(() => connection?.state() ?? CONNECTING, [connection]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** What the Home box says in the session, into `qc` (the Home box's own cache), while mounted. */
export function useHomeLive(connection: HomeConnection | null, qc: QueryClient): void {
  useEffect(() => {
    if (!connection) return;
    return connection.onLive((event) => {
      applyHomeLiveEvent(qc, event);
    });
  }, [connection, qc]);
}

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

function useHomeRead<N extends HomeCallName>(
  api: HomeAppApi | null,
  call: N,
  input: HomeCallInput<N>,
  enabled: boolean,
) {
  return useQuery({
    queryKey: homeAppQueryKey(call, input as Record<string, unknown>),
    queryFn: () => (api as HomeAppApi).call(call, input),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** A change: the Home box says what changed (`changed`) and People reads again; these also read again themselves. */
function useHomeChange<N extends HomeCallName>(
  api: HomeAppApi | null,
  call: N,
  after: readonly HomeCallName[],
) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<N>, unknown, HomeCallInput<N>>({
    mutationFn: (input) => {
      if (!api) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return api.call(call, input);
    },
    onSuccess: () => {
      for (const read of after)
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: read }] });
    },
  });
}

/** Who the person is on the Home box, with their own ways in. */
export function useHomeMe(api: HomeAppApi | null, enabled = true) {
  return useHomeRead(api, 'me', {}, enabled);
}

/** Everyone on the Home box (the owner sees their ways in too). */
export function useHomePeople(api: HomeAppApi | null, enabled = true) {
  return useHomeRead(api, 'people', {}, enabled);
}

/** The owner's open invites. */
export function useHomeInvites(api: HomeAppApi | null, enabled = true) {
  return useHomeRead(api, 'invites', {}, enabled);
}

/** Joins waiting for the owner's yes. */
export function useHomeJoins(api: HomeAppApi | null, enabled = true) {
  return useHomeRead(api, 'joins', {}, enabled);
}

/** The Home box's own Link (the owner's). */
export function useHomeOwnLink(api: HomeAppApi | null, enabled = true) {
  return useHomeRead(api, 'ownLink', {}, enabled);
}

const ME = ['me', 'people'] as const;
const PEOPLE = ['people', 'me'] as const;

/** The person's own changes: their name, a way in's name, taking a way in away, leaving the Home box. */
export function useHomeMeChanges(api: HomeAppApi | null) {
  return {
    rename: useHomeChange(api, 'me.rename', ME),
    renameWay: useHomeChange(api, 'me.ways.rename', ME),
    removeWay: useHomeChange(api, 'me.ways.remove', ME),
    leave: useHomeChange(api, 'me.leave', ME),
  };
}

/** The owner's changes to people: a role, a way in's jobs, taking a way in or a person away. */
export function useHomePeopleChanges(api: HomeAppApi | null) {
  return {
    role: useHomeChange(api, 'people.role', PEOPLE),
    jobs: useHomeChange(api, 'people.jobs', PEOPLE),
    removeWay: useHomeChange(api, 'people.ways.remove', PEOPLE),
    remove: useHomeChange(api, 'people.remove', ['people', 'invites']),
  };
}

/** The owner's invites and the joins waiting for them. */
export function useHomeInviteChanges(api: HomeAppApi | null) {
  return {
    make: useHomeChange(api, 'invites.make', ['invites']),
    cancel: useHomeChange(api, 'invites.cancel', ['invites']),
    approve: useHomeChange(api, 'joins.approve', ['joins', 'people']),
    refuse: useHomeChange(api, 'joins.refuse', ['joins']),
  };
}

/** Follow the Settings switch in the same Home's cache without asking an older box for a new call. */
export function useHomeDirectUpdatesOn(api: HomeAppApi) {
  return useHomeRead(api, 'updates.internet', {}, false).data?.on === true;
}

export function useHomeInternetUpdates(api: HomeAppApi | null, enabled: boolean) {
  const read = useHomeRead(api, 'updates.internet', {}, enabled);
  const set = useHomeChange(enabled ? api : null, 'updates.internet.set', ['updates.internet']);
  return { read, set };
}

/** Turning the Home box's own Link on or off (the owner's). */
export function useHomeOwnLinkSet(api: HomeAppApi | null) {
  return useHomeChange(api, 'ownLink.set', ['ownLink']);
}

/**
 * The owner's choice of the channel the Home box takes its updates from, Production (`stable`) or Beta (`beta`) (Home
 * API 2.2, `updates.channel.set`, HOM-109): the Home box's answer goes straight into the cached settings' `updates`.
 */
export function useHomeUpdatesChannelSet(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<'updates.channel.set'>, unknown, HomeCallInput<'updates.channel.set'>>({
    mutationFn: (input) => {
      if (!api) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return api.call('updates.channel.set', input);
    },
    onSuccess: (updates) => {
      qc.setQueryData<HomeCallOutput<'settings'>>(homeAppQueryKey('settings'), (prev) =>
        prev ? { ...prev, updates } : prev,
      );
    },
  });
}
export * from './alarmReact';
export * from './appSensorsReact';
export * from './assistanceReact';
export * from './backupRecoveryReact';
export * from './bringInFolderReact';
export * from './camerasReact';
export * from './channelSetupReact';
export * from './dashboardsReact';
export * from './deviceSetupReact';
export * from './discoveryReact';
export * from './energyReact';
export * from './entityCoverageReact';
export * from './everydayReact';
export * from './groupActionsReact';
export * from './groupsReact';
export * from './handoverReact';
export * from './healthReact';
export * from './homeQuestionReact';
export * from './householdReact';
export * from './incidentAlertsReact';
export * from './lightingRepairReact';
export * from './lightOptionsReact';
export * from './maintenanceReviewReact';
export * from './mediaReact';
export * from './migrateReact';
export * from './migrationLedgerReact';
export * from './modesReact';
export * from './moveAiReact';
export * from './moveInReact';
export * from './notifyReact';
export * from './onlineAccountsReact';
export * from './operationReviewReact';
export * from './passkeyReact';
export * from './quickAccessReact';
export * from './roomPilotReact';
export * from './routineRequestReact';
export * from './ruleReuseReact';
export * from './rulesReact';
export { useHomeTeaching } from './teachingReact';
export { useHomeWorkshopHelpers } from './workshopHelpersReact';
export * from './workshopReact';
