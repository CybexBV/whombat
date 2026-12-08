/**
 * One connection and one query cache per Home box while any of its pages is open (docs/decisions/home.md). Home, a
 * room, a device and People each hold the same one, so they share the person's sealed session and what it read; the
 * Home box's live messages go into that cache once, however many pages show. When the last page of a Home box closes,
 * its session closes and everything it read goes, so nothing of the home stays on the phone. While the app is in the
 * background the connection rests after a short grace and opens again when the app is back (`pauseInBackground`).
 */
import type { QueryClient } from '@tanstack/react-query';
import { HOME_BOX_STATUS_KEY } from '@whombat/client/home-box/react';
import { applyHomeLiveEvent, type HomeConnection } from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { QUERY_ROOT } from '@whombat/client/query';
import { AppState } from 'react-native';
import { type AppStateSource, pauseInBackground } from '../managed/backgroundPause';
import { pausableHomeConnection } from './pausable';

export interface HeldHomeBox {
  readonly box: string;
  readonly connection: HomeConnection;
  readonly queryClient: QueryClient;
  /** When the session last opened; null until it has. */
  openedAt(): string | null;
  /** The session was open at least once, so the pages may show what they read as of then. */
  hadOpen(): boolean;
  /** This page no longer needs it; the last one to let go closes it. */
  release(): void;
}

interface Kept {
  connection: HomeConnection;
  queryClient: QueryClient;
  users: number;
  openedAt: string | null;
  stop: () => void;
}

const kept = new Map<string, Kept>();

/** Holds the Home box's connection, made with `make` when no page holds it yet. */
export function holdHomeBox(
  box: string,
  make: () => HomeConnection,
  now: () => Date = () => new Date(),
  appState: AppStateSource = AppState,
): HeldHomeBox {
  let k = kept.get(box);
  if (!k) {
    const connection = pausableHomeConnection(make);
    const queryClient = makeHomeBoxQueryClient();
    let open = connection.state().phase === 'open';
    const made: Kept = {
      connection,
      queryClient,
      users: 0,
      openedAt: open ? now().toISOString() : null,
      stop: () => {},
    };
    const offLive = connection.onLive((event) => {
      applyHomeLiveEvent(queryClient, event);
    });
    const offState = connection.subscribe(() => {
      const isOpen = connection.state().phase === 'open';
      if (isOpen && !open) {
        made.openedAt = now().toISOString();
        // What the pages asked while the session was down failed: they read it all again now.
        void queryClient.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
      } else {
        void queryClient.invalidateQueries({ queryKey: HOME_BOX_STATUS_KEY });
      }
      open = isOpen;
    });
    const stopPause = pauseInBackground({
      pause: () => connection.pause(),
      resume: () => connection.resume(),
      appState,
    });
    made.stop = () => {
      stopPause();
      offLive();
      offState();
    };
    k = made;
    kept.set(box, made);
  }
  const mine = k;
  mine.users += 1;
  let released = false;
  return {
    box,
    connection: mine.connection,
    queryClient: mine.queryClient,
    openedAt: () => mine.openedAt,
    hadOpen: () => mine.openedAt !== null,
    release() {
      if (released) return;
      released = true;
      mine.users -= 1;
      if (mine.users > 0 || kept.get(box) !== mine) return;
      kept.delete(box);
      mine.stop();
      mine.connection.close();
      mine.queryClient.clear();
    },
  };
}
