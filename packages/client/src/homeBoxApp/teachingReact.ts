import { useQuery, useQueryClient } from '@tanstack/react-query';
import { HOME_BUILD_CANCEL_MINOR } from '@whombat/home-api/v2';
import { useEffect, useMemo, useReducer } from 'react';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import type { HomeConnectionState } from './connection';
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
  const qc = useQueryClient();
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const flow = useMemo(() => {
    if (!api || !person || (role !== 'owner' && role !== 'admin')) return null;
    const invalidate = async (call: string) => {
      await qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call }] });
    };
    return new TeachingFlow(api, role, locale, redraw, invalidate);
  }, [api, person, role, locale, qc]);

  // Never reuse another person's cancellation permission, even on the same Home box.
  const status = useQuery({
    queryKey: [QUERY_ROOT, 'homeBox', { call: 'builder.status' }, { person, role }],
    queryFn: () => (api as HomeAppApi).call('builder.status', {}),
    enabled: flow !== null,
    retry: false,
    gcTime: 0,
    refetchInterval: (query) => (query.state.data?.build?.state === 'running' ? 3000 : false),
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
  return flow?.view(status.data, status.isError) ?? null;
}
