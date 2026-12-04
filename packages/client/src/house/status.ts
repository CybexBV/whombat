/**
 * Lightweight House status hook for the web sidebar and phone tabs: imports only `house.status` and keeps
 * the last answer per burrow so navigation never jumps while loading, re-asking on foreground or reconnect.
 */
import { api, type HouseStatusResponse } from '@whombat/core/contracts';
import { useEffect } from 'react';
import { useSessionProtocol } from '../react/context';
import { useMyRole } from '../react/members';
import { queryHook } from '../react/queries';
import { houseAvailable, houseShown } from './index';

const useStatusQuery = queryHook(api.house.status);

/** Optional synchronous storage (e.g. localStorage on web) so the last answer survives reloads. */
export interface HouseStatusStorage {
  get(burrow: string): HouseStatusResponse | null;
  set(burrow: string, status: HouseStatusResponse): void;
  clear?(burrow: string): void;
  /** Forgets every burrow's stored answer, including ones this run never read. */
  clearAll?(): void;
}

const remembered = new Map<string, HouseStatusResponse>();
let persistentStorage: HouseStatusStorage | null = null;

/** Connects a persistent store for the last `house.status` answer per burrow. */
export function configureHouseStatusStorage(storage: HouseStatusStorage | null): void {
  persistentStorage = storage;
}

/** Reads the last remembered `house.status` for `burrow` (memory first, then configured storage). */
export function readRememberedHouseStatus(
  burrow: string | null | undefined,
): HouseStatusResponse | undefined {
  if (!burrow) return undefined;
  const mem = remembered.get(burrow);
  if (mem) return mem;
  const stored = persistentStorage?.get(burrow) ?? null;
  if (stored) {
    remembered.set(burrow, stored);
    return stored;
  }
  return undefined;
}

/** Updates the remembered `house.status` for `burrow` immediately (called on read, setup, and remove). */
export function rememberHouseStatus(burrow: string, status: HouseStatusResponse): void {
  remembered.set(burrow, status);
  persistentStorage?.set(burrow, status);
}

/** Clears remembered `house.status` entries, in memory and in the configured storage (sign-out, tests). */
export function clearRememberedHouseStatus(burrow?: string): void {
  if (burrow) {
    remembered.delete(burrow);
    persistentStorage?.clear?.(burrow);
    return;
  }
  for (const known of remembered.keys()) persistentStorage?.clear?.(known);
  remembered.clear();
  persistentStorage?.clearAll?.();
}

/**
 * Whether a house exists on this Whombat for the owner: asks `house.status` only when the session's
 * protocol knows House (`HOUSE_MINOR`) and the viewer is the owner, keeping the last known answer while
 * reloading so the sidebar and phone tabs never jump.
 */
export function useHouseStatus(burrow: string | null | undefined) {
  const protocol = useSessionProtocol();
  const role = useMyRole(burrow);
  const owner = role.known && role.role === 'owner';
  const available = houseAvailable({ protocol, owner });
  // On a cold start before the session handshake reports the box's protocol minor (`protocol == null`),
  // reuse the persisted/remembered status for the owner so tabs and sidebar never jump.
  const canUseRemembered = owner && (available || protocol == null);
  const initial = canUseRemembered ? readRememberedHouseStatus(burrow) : undefined;

  const query = useStatusQuery(burrow ? { params: { burrow } } : null, {
    enabled: available && Boolean(burrow),
    retry: false,
    staleTime: 60_000,
    ...(initial ? { placeholderData: initial } : {}),
  });

  useEffect(() => {
    if (burrow && query.data) {
      rememberHouseStatus(burrow, query.data);
    }
  }, [burrow, query.data]);

  const houseStatus = canUseRemembered ? (query.data ?? initial) : undefined;
  const shown =
    protocol == null
      ? owner && houseStatus?.exists === true
      : houseShown({ protocol, owner, exists: houseStatus?.exists });
  return {
    ...query,
    available,
    shown,
    exists: houseStatus?.exists === true,
    houseStatus,
  };
}
