import { type KnownThings, type ThingCard, thingCardFor } from '@whombat/client';
import { useHostsFleet, useHostsStatus } from '@whombat/client/hosts/react';
import { useHomeOverview } from '@whombat/client/react';
import { useCallback, useMemo } from 'react';

/**
 * The Dusty card for something about one of the person's things (painted-dusty.md): a chat card or an Inbox item about
 * a server or a connection. It reads what the sidebar and the Inbox already read (Home's things, the fleet's servers),
 * the same queries, so a card adds no request and many cards in a thread share them.
 */
export function useThingCard(burrow: string): (id: string | null | undefined) => ThingCard | null {
  const { data } = useHomeOverview({ params: { burrow } });
  const status = useHostsStatus({ params: { burrow } }, { retry: false });
  const present = status.data?.present === true;
  const fleet = useHostsFleet(present ? { params: { burrow }, query: {} } : null, { retry: 1 });
  const servers = fleet.data?.servers;
  const known = useMemo<KnownThings>(() => ({ things: data?.things, servers }), [data?.things, servers]);
  return useCallback((id) => thingCardFor(id, known), [known]);
}
