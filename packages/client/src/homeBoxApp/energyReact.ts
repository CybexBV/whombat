/**
 * Energy for any home in React (Home API 2.8): the Energy tab's period (`energy` with `period` and `day`), the energy
 * settings (`energy.sources`, `energy.sources.set`, `energy.tariff`, `energy.tariff.set`), and a device value's longer
 * history (`history` with `range`). Works on web and React Native.
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  EnergyPeriod,
  HistoryRange,
  HomeCallInput,
  HomeCallName,
  HomeCallOutput,
} from '@whombat/home-api/v2';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { QUERY_ROOT } from '../query/keys';
import type { HomeAppApi } from './api';
import { homeAppQueryKey } from './reactBase';

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** The Energy tab's period around `day`; the previous period stays on screen while the next one is read. */
export function useHomeEnergyPeriod(
  api: HomeAppApi | null,
  input: { period: EnergyPeriod; day: string },
  enabled = true,
) {
  return useQuery({
    queryKey: homeAppQueryKey('energy', { period: input.period, day: input.day }),
    queryFn: () => (api as HomeAppApi).call('energy', { period: input.period, day: input.day }),
    enabled: api !== null && enabled,
    placeholderData: keepPreviousData,
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}

/** A device value's history over a range (`day`, `week`, `month`, `year`) ending around `day`. */
export function useHomeHistoryRange(
  api: HomeAppApi | null,
  input: { values: string[]; day: string; range: HistoryRange } | null,
  enabled = true,
) {
  const ready = !!input && input.values.length > 0;
  return useQuery({
    queryKey: homeAppQueryKey(
      'history',
      ready ? { values: input.values, day: input.day, range: input.range } : {},
    ),
    queryFn: () => (api as HomeAppApi).call('history', input as HomeCallInput<'history'>),
    enabled: api !== null && enabled && ready,
    placeholderData: keepPreviousData,
    retry: retryReadOnce,
    staleTime: 60_000,
  });
}

/** Which device value is the grid, the sun, the battery, the car and the gas (admins). */
export function useHomeEnergySources(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('energy.sources'),
    queryFn: () => (api as HomeAppApi).call('energy.sources', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

/** The home's tariff, or null before anyone set one. */
export function useHomeEnergyTariff(api: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('energy.tariff'),
    queryFn: () => (api as HomeAppApi).call('energy.tariff', {}),
    enabled: api !== null && enabled,
    retry: retryReadOnce,
  });
}

function useEnergyChange<N extends 'energy.sources.set' | 'energy.tariff.set'>(
  api: HomeAppApi | null,
  call: N,
  read: HomeCallName,
) {
  const qc = useQueryClient();
  return useMutation<HomeCallOutput<N>, unknown, HomeCallInput<N>>({
    mutationFn: (input) => {
      if (!api) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      return api.call(call, input);
    },
    onSuccess: (output) => {
      // The answer is the new state: shown at once, and the periods read again with it.
      qc.setQueryData(homeAppQueryKey(read), output);
      void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox', { call: 'energy' }] });
    },
  });
}

/** Sets one or more roles: Let Home pick (`auto`), none (`null`), or a device value. */
export function useHomeEnergySourcesSet(api: HomeAppApi | null) {
  return useEnergyChange(api, 'energy.sources.set', 'energy.sources');
}

/** Sets the tariff (`null` removes it). */
export function useHomeEnergyTariffSet(api: HomeAppApi | null) {
  return useEnergyChange(api, 'energy.tariff.set', 'energy.tariff');
}
