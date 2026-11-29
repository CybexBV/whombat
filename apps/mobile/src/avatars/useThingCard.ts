/**
 * The Dusty card for something about one of the person's things (painted-dusty.md): a chat card or an Inbox item about
 * a server or a connection. It reads what Servers and the Inbox already read (Home's things, the fleet's servers), the
 * same queries, so a card adds no request and many cards in a thread share them.
 */
import { type KnownThings, type ThingCard, thingCardFor } from '@whombat/client';
import { useHostsFleet, useHostsStatus } from '@whombat/client/hosts/react';
import { useHomeOverview } from '@whombat/client/react';
import { useCallback, useMemo } from 'react';
import { useBurrowBase } from '../data/BurrowProvider';

export function useThingCard(): (id: string | null | undefined) => ThingCard | null {
  const { slug } = useBurrowBase();
  const home = useHomeOverview({ params: { burrow: slug } }, { retry: false });
  const status = useHostsStatus({ params: { burrow: slug } }, { retry: false });
  const present = status.data?.present === true;
  const fleet = useHostsFleet(present ? { params: { burrow: slug } } : null, { retry: false });
  const things = home.data?.things;
  const servers = fleet.data?.servers;
  const known = useMemo<KnownThings>(() => ({ things, servers }), [things, servers]);
  return useCallback((id) => thingCardFor(id, known), [known]);
}
