/**
 * Reads a home's health for All Whombats' Inbox over the person's own sealed session to it (docs/decisions/multi-box.md):
 * once when the session is open, again when the home says something the Inbox shows changed, and when the person pulls
 * to refresh. No timer: a home that says nothing is read once. The app opens the session only while the Inbox shows and
 * stops the watch when it goes.
 */
import { type HomeHealth, readHomeHealth } from '../boxHealth';
import { homeAppApi } from '../homeBoxApp/api';
import type { HomeConnection } from '../homeBoxApp/connection';
import { type HomeHealthRead, homeHealthChanged } from './homeRows';

export interface HomeHealthWatch {
  /** Reads now (pull to refresh); a session that isn't open is tried again instead. */
  refresh(): void;
  stop(): void;
}

export interface HomeHealthWatchOptions {
  /** The reader; `readHomeHealth` unless a test's. */
  read?: (
    api: ReturnType<typeof homeAppApi>,
    options: { owner: boolean; deadlineMs?: number },
  ) => Promise<HomeHealth | HomeHealthRead | null>;
  deadlineMs?: number;
}

/**
 * Watches one home's health while the Inbox shows: `onHealth` hears each answer the home gave (a read that couldn't
 * say leaves the last one standing). Reads never overlap: what changed during one is read once after it.
 */
export function watchHomeHealth(
  connection: Pick<HomeConnection, 'state' | 'subscribe' | 'session' | 'onLive' | 'retry'>,
  onHealth: (health: HomeHealthRead) => void,
  options: HomeHealthWatchOptions = {},
): HomeHealthWatch {
  const read = options.read ?? readHomeHealth;
  const api = homeAppApi(() => connection.session());
  let stopped = false;
  let reading = false;
  let again = false;
  let wasOpen = false;

  const run = async () => {
    if (stopped) return;
    if (reading) {
      again = true;
      return;
    }
    const state = connection.state();
    if (state.phase !== 'open') return;
    reading = true;
    again = false;
    try {
      const health = await read(api, {
        owner: state.you.role === 'owner',
        ...(options.deadlineMs !== undefined && { deadlineMs: options.deadlineMs }),
      }).catch(() => null);
      if (health && !stopped) onHealth(health);
    } finally {
      reading = false;
    }
    if (again && !stopped) void run();
  };

  const offState = connection.subscribe(() => {
    const open = connection.state().phase === 'open';
    // A session that opens (first, or again after a drop) is read; one that stays open waits for its messages.
    if (open && !wasOpen) void run();
    wasOpen = open;
  });
  const offLive = connection.onLive((event) => {
    if (homeHealthChanged(event)) void run();
  });
  wasOpen = connection.state().phase === 'open';
  if (wasOpen) void run();

  return {
    refresh() {
      if (stopped) return;
      if (connection.state().phase === 'open') void run();
      else connection.retry();
    },
    stop() {
      stopped = true;
      offState();
      offLive();
    },
  };
}
