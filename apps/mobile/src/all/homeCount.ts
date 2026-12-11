/**
 * What the person's homes add to All Whombats' Inbox count (docs/decisions/multi-box.md): the Inbox sets it while it
 * shows and reads the homes, the tab's badge reads it. Small, so the tab bar doesn't load the Inbox's code with the app.
 */
import { useSyncExternalStore } from 'react';

let count = 0;
const listeners = new Set<() => void>();

export const homeInboxCounted = {
  get: () => count,
  set(next: number) {
    if (next === count) return;
    count = next;
    for (const l of [...listeners]) l();
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

/** What the homes' rows add to All Whombats' Inbox count now; nothing while the Inbox doesn't show. */
export function useAllHomeInboxCount(): number {
  return useSyncExternalStore(homeInboxCounted.subscribe, homeInboxCounted.get, homeInboxCounted.get);
}
