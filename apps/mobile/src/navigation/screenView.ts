/**
 * What is on screen, for the Whombat (`viewing.set`, Whombat notifications.md): the box keeps back the push for a
 * message the person is reading already. Pure: which screen is in front comes from the navigation state, and which
 * conversation it shows from the screens themselves (`ShownStore`), since Chat's open room and a thread's conversation
 * are only known once the screen has them.
 *
 * Told: the person's own room (Chat or Private, Feedback) and a channel, with a thread open in one of them on top. A
 * room's list of threads is the room with no thread; Chat's list of rooms, another tab or page, and the app away from
 * the front are nothing.
 */
import type { ScreenView } from '@whombat/client/session';

/** What a screen shows: the person's own room, a channel, or a conversation of another kind (not told). */
export type ShownKind = 'room' | 'channel' | 'other';

export interface Shown {
  conversationId: string;
  kind: ShownKind;
}

/** The screen in front: the deepest focused route (`navigationRef.getCurrentRoute()`). */
export interface CurrentRoute {
  name: string;
  key: string;
  params?: object | undefined;
}

/**
 * The view to tell the Whombat. `shown` answers for a route what its screen shows now; `active`: the app is in front
 * (`AppState` 'active'), else nothing is on screen.
 */
export function screenViewOf(
  route: CurrentRoute | undefined,
  shown: (routeKey: string) => Shown | undefined,
  active: boolean,
): ScreenView | null {
  if (!active || !route) return null;
  const here = shown(route.key);
  if (!here || here.kind === 'other') return null;
  switch (route.name) {
    // The Chat tab with a room open (Private or a channel), and the Feedback room: their list of threads.
    case 'ChatRoom':
    case 'Feedback':
      return { conversationId: here.conversationId, threadRootId: null };
    case 'Thread': {
      const rootId = (route.params as { messageId?: unknown } | undefined)?.messageId;
      return typeof rootId === 'string' && rootId
        ? { conversationId: here.conversationId, threadRootId: rootId }
        : null;
    }
    default:
      return null;
  }
}

/** What each mounted screen says it shows, by its route's key. */
export interface ShownStore {
  get(routeKey: string): Shown | undefined;
  set(routeKey: string, shown: Shown | null): void;
  subscribe(listener: () => void): () => void;
}

export function createShownStore(): ShownStore {
  const byRoute = new Map<string, Shown>();
  const listeners = new Set<() => void>();
  return {
    get: (routeKey) => byRoute.get(routeKey),
    set(routeKey, shown) {
      const before = byRoute.get(routeKey);
      if (shown) {
        if (before?.conversationId === shown.conversationId && before.kind === shown.kind) return;
        byRoute.set(routeKey, { conversationId: shown.conversationId, kind: shown.kind });
      } else {
        if (!before) return;
        byRoute.delete(routeKey);
      }
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
