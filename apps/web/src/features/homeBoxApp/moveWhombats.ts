/**
 * The person's Whombats the move reads Home Assistant through, kept open while a page needs them: the move's own pages
 * and the card on Rooms before the move starts. Apart from the move's pages, so Rooms doesn't load them.
 */
import type { HomeMigrateWhombat } from '@whombat/client/home-box-app/react';
import { useEffect, useSyncExternalStore } from 'react';
import type { HomeBoxHere } from './context';

/** How often a page asks the app to keep its sessions with the person's Whombats open while it reads through them. */
const HOLD_WHOMBATS_MS = 20_000;

/** The person's Whombats that answer the move's own calls, kept open while `enabled`. */
export function useMoveWhombats(
  here: HomeBoxHere,
  enabled = true,
): { whombats: readonly HomeMigrateWhombat[]; looking: boolean } {
  const hub = here.hub;
  const whombats = useSyncExternalStore(hub.subscribe, hub.haWhombats, hub.haWhombats);
  const looking = useSyncExternalStore(hub.subscribe, hub.haLooking, hub.haLooking);
  useEffect(() => {
    if (!enabled) return;
    hub.holdWhombats();
    const timer = setInterval(() => hub.holdWhombats(), HOLD_WHOMBATS_MS);
    return () => clearInterval(timer);
  }, [hub, enabled]);
  return { whombats, looking };
}
