import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HOME_BUILD_CANCEL_MINOR } from '@whombat/home-api/v2';
import { useEffect, useMemo, useReducer } from 'react';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import type { HomeConnectionState } from './connection';
import { homeHasConnectorRepair } from './connectorRepair';
import { TeachingFlow } from './teachingFlow';

/** Home alone knows who started a build, including when returning from another phone or browser. */
export function useHomeTeaching(
  api: HomeAppApi | null,
  state: HomeConnectionState | null,
  locale?: string | null,
  enabled = true,
) {
  const who =
    enabled && state?.phase === 'open' && state.api.major === 2 && state.api.minor >= HOME_BUILD_CANCEL_MINOR
      ? state.you
      : null;
  const person = who?.person;
  const role = who?.role;
  // Repairs follow the session's own Home API and the person's role now, never a remembered one.
  const repairs = !!who && state?.phase === 'open' && homeHasConnectorRepair(state.api);
  const qc = useQueryClient();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const flow = useMemo(() => {
    if (!api || !person || (role !== 'owner' && role !== 'admin')) return null;
    const invalidate = async (call: string) => {
      await qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
    };
    return new TeachingFlow(api, role, locale, redraw, invalidate, repairs);
  }, [api, person, role, locale, qc, repairs]);

  // Never reuse another person's cancellation permission, even on the same Home box.
  const status = useQuery({
    queryKey: [QUERY_ROOT, 'homeBox', { call: 'builder.status' }, { person, role }],
    queryFn: () => (api as HomeAppApi).call('builder.status', {}),
    enabled: flow !== null,
    retry: false,
    gcTime: 0,
    refetchInterval: (query) => (query.state.data?.build?.state === 'running' ? 3000 : false),
  });
  const wants = flow?.wants;
  const connectors = useQuery({
    queryKey: [QUERY_ROOT, 'homeBox', { call: 'connectors' }, { person, role }],
    queryFn: () => (api as HomeAppApi).call('connectors', {}),
    enabled: !!wants?.connectors,
    retry: false,
    gcTime: 0,
  });
  const connector = wants?.versions ?? null;
  const versions = useQuery({
    queryKey: [QUERY_ROOT, 'homeBox', { call: 'connectors.repair' }, { connector, person, role }],
    queryFn: () =>
      (api as HomeAppApi).call('connectors.repair', { action: 'versions', connector: connector as string }),
    enabled: connector !== null,
    retry: false,
    gcTime: 0,
    // A fix being learned moves on by itself; its connector's versions say when it is ready.
    refetchInterval: (query) => {
      const data = query.state.data;
      return data?.status === 'versions' && data.repair?.state === 'running' ? 5000 : false;
    },
  });
  useEffect(() => {
    if (!flow) return;
    return flow.attach();
  }, [flow]);
  const checking = flow?.checking;
  useEffect(() => {
    if (!flow || !checking) return;
    const timer = setInterval(() => flow.checkSignin(checking), 1800);
    return () => clearInterval(timer);
  }, [flow, checking]);
  const waiting = flow?.waiting;
  useEffect(() => {
    if (!flow || !waiting) return;
    const timer = setTimeout(() => flow.advanceWait(waiting), 1000);
    return () => clearTimeout(timer);
  }, [flow, waiting]);
  return (
    flow?.view(status.data, status.isError, {
      connectors: connectors.data,
      versions: connector ? versions.data : undefined,
      failed: versions.isError,
    }) ?? null
  );
}
