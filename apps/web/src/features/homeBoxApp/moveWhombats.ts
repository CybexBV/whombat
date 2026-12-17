/**
 * The person's Whombats the move reads Home Assistant through, kept open while a page needs them: the move's own pages
 * and the card on Rooms before the move starts. Apart from the move's pages, so Rooms doesn't load them.
 */
import { type HomeMigrateWhombat, useHomeMoveLooking } from '@whombat/client/home-box-app/react';
import { useLayoutEffect, useState, useSyncExternalStore } from 'react';
import type { HomeBoxHere } from './context';

/** How often a page asks the app to keep its sessions with the person's Whombats open while it reads through them. */
const HOLD_WHOMBATS_MS = 20_000;

/**
 * The person's Whombats that answer the move's own calls, kept open while `enabled`, and whether the page still waits
 * for more (`looking`): until the app was asked to open its sessions with them, while one is still opening, and at most
 * `useHomeMoveLooking`'s while.
 */
export function useMoveWhombats(
  here: HomeBoxHere,
  enabled = true,
): { whombats: readonly HomeMigrateWhombat[]; looking: boolean } {
  const hub = here.hub;
  const whombats = useSyncExternalStore(hub.subscribe, hub.haWhombats, hub.haWhombats);
  const opening = useSyncExternalStore(hub.subscribe, hub.haLooking, hub.haLooking);
  // Before the first hold the app can't say yet whether a session is still to open: the first draw waits for it. The
  // hold goes before the page shows, so it never flashes a wait it doesn't need.
  const [held, setHeld] = useState(false);
  useLayoutEffect(() => {
    if (!enabled) return;
    hub.holdWhombats();
    setHeld(true);
    const timer = setInterval(() => hub.holdWhombats(), HOLD_WHOMBATS_MS);
    return () => clearInterval(timer);
  }, [hub, enabled]);
  const looking = useHomeMoveLooking(enabled && (!held || opening));
  return { whombats, looking };
}
