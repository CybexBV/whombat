/**
 * Whether a page of the move holds the person's Whombats at all, so it may offer to look through them
 * (docs/decisions/product-apps.md): read from the app's own list of them, which opens no session and asks no Whombat
 * anything. The move asks them only after the person picks one their Whombats reach (`useHomeMoveLook`).
 */
import { mayAskWhombat } from '@whombat/client/home-box/v2';
import type { HomeMigrateWhombat } from '@whombat/client/home-box-app/react';
import { useSyncExternalStore } from 'react';
import type { HomeBoxHere } from './context';

/** None of the person's Whombats, the same list every time, while the move may not ask them. */
export const NO_WHOMBATS: readonly HomeMigrateWhombat[] = [];

/**
 * The page holds the person's Whombats: one they own or may own is in the app's list, one already answers, or the app
 * doesn't know them yet. A page with none (Home on its own, a Whombat's own page) offers only the address and token.
 */
export function useMoveWhombatsHeld(here: HomeBoxHere): boolean {
  const hub = here.hub;
  const read = () =>
    // The assistant's list also names Whombats this app is only let in at (away, or a member's): the move never asks those.
    (hub.assistantSources?.() ?? []).some(mayAskWhombat) || hub.haWhombats().length > 0 || hub.haLooking();
  return useSyncExternalStore(hub.subscribe, read, read);
}
