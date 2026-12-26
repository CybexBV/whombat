import { api } from '@whombat/core/contracts';
import { INFRASTRUCTURE_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useSessionProtocol } from './context';
import { queryHook } from './queries';

const useInfrastructureQuery = queryHook(api.things.infrastructure);
const REFRESH_MS = 30_000;

/** The map and recurring problems share one read while the page is open. Older boxes are never asked. */
export function useInfrastructure(burrow: string, options: { fresh?: boolean; enabled?: boolean } = {}) {
  const protocol = useSessionProtocol();
  const supported = protocolAtLeast(protocol, INFRASTRUCTURE_MINOR);
  const query = useInfrastructureQuery(supported ? { params: { burrow } } : null, {
    retry: false,
    enabled: options.enabled !== false && supported,
    // A confirmation needs a new check even if the person just visited the map.
    staleTime: options.fresh ? 0 : REFRESH_MS,
    refetchOnMount: options.fresh ? 'always' : true,
    refetchInterval: REFRESH_MS,
  });
  return { supported, negotiated: protocol !== null, ...query };
}
