/**
 * What the person has in front of them, told to the Whombat so it keeps back the push for a message they are reading
 * already (`viewing.set`; Whombat notifications.md). Pure: the address and the page's state in, the view out; the
 * browser's listeners are `useReportScreenView`'s.
 */
import type { ScreenView } from '@whombat/client/session';
import { ConversationId, MessageId } from '@whombat/core/ids';
import { validateRoomSearch } from '../routing/search';
import type { ShellLocation } from './location';

/** Without a pointer, key, touch or scroll for this long, nobody is reading: nothing is on screen. */
export const IDLE_AFTER_MS = 2 * 60_000;

export interface ScreenViewInput {
  location: ShellLocation;
  /** The address's search (`?thread=` opens a thread). */
  search: Record<string, unknown>;
  /** The conversation ids of the person's own rooms, Chat and Feedback, when known. */
  rooms: { chat?: string | null; feedback?: string | null };
}

/**
 * The conversation on screen and the thread open in it, from the address: Chat or Feedback (`/chat`, `/feedback`) and a
 * channel (`/channels/<id>`), with `?thread=<root>` for the open thread and null for the list of threads. Any other
 * page is null.
 */
export function screenViewOf({ location, search, rooms }: ScreenViewInput): ScreenView | null {
  const conversationId =
    location.kind === 'room'
      ? (rooms[location.room] ?? null)
      : location.kind === 'channel'
        ? location.id
        : null;
  if (!conversationId || !ConversationId.safeParse(conversationId).success) return null;
  // The same rules the rooms read their search with: a plan or the pinned messages win over a thread.
  const thread = validateRoomSearch(search).thread ?? null;
  return {
    conversationId,
    threadRootId: thread && MessageId.safeParse(thread).success ? thread : null,
  };
}

export interface PageState {
  /** `document.visibilityState === 'visible'`. */
  visible: boolean;
  /** The window has focus. */
  focused: boolean;
  /** When the person last did something on the page (ms). */
  lastActive: number;
  now: number;
}

/** Whether the page counts as in front of the person: shown, focused and used within the last two minutes. */
export function pageInFront({ visible, focused, lastActive, now }: PageState): boolean {
  return visible && focused && now - lastActive < IDLE_AFTER_MS;
}

/** What to tell the Whombat: the view while the page is in front, else nothing. */
export function reportedView(view: ScreenView | null, inFront: boolean): ScreenView | null {
  return inFront ? view : null;
}
