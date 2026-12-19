import { useQueries } from '@tanstack/react-query';
import type { HaWhombatSource } from '@whombat/client/home-box/v2';
import { useCallback, useSyncExternalStore } from 'react';
import { useAppServicesOrNull } from '../../app/appServicesContext';
import type { HomeBoxHub } from './hub';

/**
 * The account site has a pool. A Whombat's own address has just its session, and a direct Home URL skips the
 * normal Chat shell's account lookup. Observe that lookup in the Whombat's cache, never in the Home box's.
 * Discovery and Ask both need the enrolled box even while it is away or the person is only a member there.
 */
export function useHomeAssistantSources(hub: HomeBoxHub, enabled = true) {
  const services = useAppServicesOrNull();
  const local =
    services?.managed?.page?.kind === 'box' && !services.managed.unified ? services.managed : null;
  const session = local && services ? services.session : null;
  const subscribe = useCallback(
    (listener: () => void) => {
      const offHub = hub.subscribe(listener);
      const offSession = session?.onState(listener);
      return () => {
        offHub();
        offSession?.();
      };
    },
    [hub, session],
  );
  const status = () => session?.state().status;
  const open = useSyncExternalStore(subscribe, status, status) === 'open';
  const queries = services && open && enabled ? [services.queries.me.get()] : [];
  const [me] = useQueries({ queries }, services?.queryClient);
  const sources = (): readonly HaWhombatSource[] => {
    if (!local || !session) return hub.assistantSources?.() ?? [];
    const state = session.state();
    const account = state.status === 'open' ? state.info.account : null;
    // A failed refresh keeps the last successful data in the cache. It cannot confirm ownership.
    const role =
      account && !me?.isError && me?.data?.account.id === account.id ? me.data.memberships[0]?.role : null;
    const connecting = state.status === 'connecting' || (state.status === 'open' && !!me?.isPending);
    return [
      {
        device: local.applianceId,
        name: local.applianceName ?? local.applianceFingerprint,
        peer: local.appliancePeerId,
        enrolled: true,
        session: state.status === 'open' && !role && !connecting ? null : session,
        owner: role === 'owner',
        member: role === 'member',
        connecting,
      },
    ];
  };
  const hold = () => {
    if (local) void me?.refetch();
    else hub.holdWhombats();
  };
  return { local, sources, subscribe, hold, known: () => !!local || !hub.haLooking() };
}
