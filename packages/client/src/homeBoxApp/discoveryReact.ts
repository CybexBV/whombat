/**
 * React Query hooks for Home API 2.5: passive network discovery, manual single-IP add/test, home place settings
 * (name, time zone, coordinates), and direct floor/room/device management. Works on both web and React Native.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { HomeCallInput, HomeCallName, HomeCallOutput } from '@whombat/home-api/v2';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import { readHomeDiscovery } from './discovery';
import { homeAppQueryKey } from './reactBase';

function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

function useV2Mutation<N extends HomeCallName>(
  api: HomeAppApi | null,
  call: N,
  invalidate: readonly HomeCallName[],
) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<N>, unknown, HomeCallInput<N>>({
    mutationFn: (input) => {
      if (!api) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return api.call(call, input);
    },
    onSuccess: () => {
      for (const read of invalidate) {
        void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: read }] });
      }
    },
  });
}

export function useHomeDiscovery(api: HomeAppApi | null, includeIgnored = false, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('discovery', { includeIgnored }),
    queryFn: () => readHomeDiscovery(api as HomeAppApi, includeIgnored),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

export function useHomeDiscoveryScan(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<'discovery.scan'>, unknown, HomeCallInput<'discovery.scan'> | undefined>({
    mutationFn: (input) => {
      if (!api) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return api.call('discovery.scan', input ?? {});
    },
    onSuccess: (list) => {
      qc.setQueryData(homeAppQueryKey('discovery', { includeIgnored: false }), list);
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'discovery' }] });
    },
  });
}

export function useHomeDiscoveryAdd(api: HomeAppApi | null) {
  return useV2Mutation(api, 'discovery.add', ['discovery', 'overview', 'devices', 'sources', 'settings']);
}

export function useHomeDiscoveryAddManual(api: HomeAppApi | null) {
  return useV2Mutation(api, 'discovery.addManual', [
    'discovery',
    'overview',
    'devices',
    'sources',
    'settings',
  ]);
}

export function useHomeDiscoveryIgnore(api: HomeAppApi | null) {
  return useV2Mutation(api, 'discovery.ignore', ['discovery']);
}

export function useHomePlace(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('place', {}),
    queryFn: () => (api as HomeAppApi).call('place', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

export function useHomePlaceSet(api: HomeAppApi | null) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<'place.set'>, unknown, HomeCallInput<'place.set'>>({
    mutationFn: (input) => {
      if (!api) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return api.call('place.set', input);
    },
    onSuccess: (place) => {
      qc.setQueryData(homeAppQueryKey('place', {}), place);
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'settings' }] });
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'overview' }] });
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'rules' }] });
    },
  });
}

export function useHomeFloorChanges(api: HomeAppApi | null) {
  return {
    create: useV2Mutation(api, 'floors.create', ['overview']),
    rename: useV2Mutation(api, 'floors.rename', ['overview']),
    remove: useV2Mutation(api, 'floors.delete', ['overview']),
  };
}

export function useHomeRoomChanges(api: HomeAppApi | null) {
  return {
    create: useV2Mutation(api, 'rooms.create', ['overview']),
    update: useV2Mutation(api, 'rooms.update', ['overview', 'room', 'devices']),
    remove: useV2Mutation(api, 'rooms.delete', ['overview', 'devices']),
  };
}

export function useHomeDeviceChanges(api: HomeAppApi | null) {
  return {
    update: useV2Mutation(api, 'devices.update', ['overview', 'room', 'devices', 'device']),
    remove: useV2Mutation(api, 'devices.delete', [
      'overview',
      'room',
      'devices',
      'sources',
      'settings',
      'discovery',
    ]),
  };
}
