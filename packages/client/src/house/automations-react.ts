/**
 * React Query hooks for Whombat House helpers and named sequences (`@whombat/client/house/react`):
 *
 * - `useHouseHelpers`: lists every house helper with its live runtime state (`house.automations.helpers`).
 * - `useHouseHelperOperate`: applies a live helper operation (`house.automations.helperSet` with `action: 'operate'`).
 * - `useHouseSequences`: lists every named sequence and (at minor 82+) its resolved step summary (`house.automations.sequences`).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  api,
  type HouseAutomationsHelperSetResponse,
  type HouseAutomationsHelpersResponse,
  type HouseAutomationsSequencesResponse,
} from '@whombat/core/contracts';
import type { HouseHelperId, HouseHelperOperation } from '@whombat/core/house';
import { HOUSE_AUTOMATIONS_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import type { CommitResult } from '../http/types';
import { invalidateHouseQueries } from '../query/house';
import { endpointKey } from '../query/keys';
import { useSessionProtocol, useWhombat } from '../react/context';

const h = api.house;
const FRESH_MS = 15_000;

function okOrThrow<T>(result: CommitResult<T>): T {
  if (result.status === 'ok') return result.data;
  throw new Error(result.status === 'blocked' ? result.message : 'That needs an approval first.');
}

/** Lists every house helper and its live value (`house.automations.helpers`, owner only). */
export function useHouseHelpers(burrow: string | null | undefined, options?: { enabled?: boolean }) {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  const supported = !client.session || protocolAtLeast(protocol, HOUSE_AUTOMATIONS_MINOR);
  const enabled = Boolean(burrow) && supported && (options?.enabled ?? true);
  return useQuery<HouseAutomationsHelpersResponse, Error>({
    queryKey: endpointKey(h['automations.helpers'], { params: { burrow: burrow ?? '' } } as never),
    enabled,
    retry: false,
    staleTime: FRESH_MS,
    queryFn: async ({ signal }) =>
      okOrThrow(
        await client.request(h['automations.helpers'], {
          params: { burrow: burrow ?? '' },
          signal,
        }),
      ),
  });
}

/** Operates a helper (toggle mode, step/reset number, control timer, pick select, set text/datetime). */
export function useHouseHelperOperate(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    HouseAutomationsHelperSetResponse,
    Error,
    { helperId: HouseHelperId; operation: HouseHelperOperation }
  >({
    retry: false,
    mutationFn: async ({ helperId, operation }) =>
      okOrThrow(
        await client.request(h['automations.helperSet'], {
          params: { burrow },
          body: { action: 'operate', helperId, operation },
        }),
      ),
    onSuccess: (data) => {
      if (!data.helper) return;
      const updated = data.helper;
      qc.setQueryData<HouseAutomationsHelpersResponse>(
        endpointKey(h['automations.helpers'], { params: { burrow } } as never),
        (old) => {
          if (!old) return old;
          return {
            ...old,
            helpers: old.helpers.map((item) =>
              item.definition.id === updated.definition.id ? updated : item,
            ),
          };
        },
      );
    },
    onSettled: () => {
      invalidateHouseQueries(qc, ['house.automations.helpers']);
    },
  });
}

/** Lists every named sequence and (at minor 82+) its resolved step summary (`house.automations.sequences`, owner only). */
export function useHouseSequences(burrow: string | null | undefined, options?: { enabled?: boolean }) {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  const supported = !client.session || protocolAtLeast(protocol, HOUSE_AUTOMATIONS_MINOR);
  const enabled = Boolean(burrow) && supported && (options?.enabled ?? true);
  return useQuery<HouseAutomationsSequencesResponse, Error>({
    queryKey: endpointKey(h['automations.sequences'], { params: { burrow: burrow ?? '' } } as never),
    enabled,
    retry: false,
    staleTime: FRESH_MS,
    queryFn: async ({ signal }) =>
      okOrThrow(
        await client.request(h['automations.sequences'], {
          params: { burrow: burrow ?? '' },
          signal,
        }),
      ),
  });
}
