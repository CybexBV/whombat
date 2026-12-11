/**
 * What All Whombats' lists gathered (`data.tsx`), as the tabs and their badges read it: small, so the tab bar doesn't
 * load the gathering code with the app.
 */
import type { InboxRow, NeedsYouButton, NeedsYouListView } from '@whombat/client';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import type { HomeSeverity, NeedsYouItem } from '@whombat/core';
import { createContext, useContext, useMemo } from 'react';
import { useAllHomeInboxCount } from './homeCount';
import type { ScopeValue } from './scope';

/** One Whombat's Chat in All Whombats. */
export interface ChatList {
  device: string;
  /** Its open threads as its Chat draws them, each with its last activity. */
  rows: readonly { row: InboxRow; at: string }[];
  /** What is unread in its Chat and Feedback: its share of the Chat tab's badge. */
  unread: number;
  loading: boolean;
  /** Its Chat couldn't be read (the calm line over the list names it). */
  failed: boolean;
  hasMore: boolean;
  /** Its providers for its rows; null for the open Whombat. */
  scope: ScopeValue | null;
  act(rootId: string, id: 'settle' | 'mark_unread' | 'mark_read'): void;
  prefetch(rootId: string): void;
  refetch(): Promise<unknown>;
  loadMore(): void;
}

/** One Whombat's Inbox in All Whombats. */
export interface InboxList {
  device: string;
  view: NeedsYouListView | null;
  /** Its assistant: “Dusty”. */
  assistant: string;
  /** Its share of the Inbox tab's badge. */
  badge: { count: number; tone: HomeSeverity | null };
  loading: boolean;
  failed: boolean;
  scope: ScopeValue | null;
  /** Carries out one of its rows' buttons there. */
  run(item: NeedsYouItem, button: NeedsYouButton): Promise<boolean>;
  refetch(): Promise<unknown>;
}

export interface AllData {
  /** Every Whombat in the pool's order (the person's), the open one among them. */
  devices: readonly string[];
  boxes: readonly WhombatPoolSnapshot[];
  /** The open Whombat. */
  mounted: string;
  chats: ReadonlyMap<string, ChatList>;
  inboxes: ReadonlyMap<string, InboxList>;
}

export const DataContext = createContext<AllData | null>(null);

/** The gathered lists while All Whombats is on; null otherwise. */
export function useAllData(): AllData | null {
  return useContext(DataContext);
}

/**
 * The tabs' badges in All Whombats: every Whombat's together, and the homes' while the Inbox shows them; null while All
 * Whombats is off.
 */
export function useAllCounts(): { chat: number; inbox: { count: number; tone: HomeSeverity | null } } | null {
  const data = useAllData();
  // The homes' rows count while the Inbox shows them, as a Whombat's Needs you does.
  const homes = useAllHomeInboxCount();
  return useMemo(() => {
    if (!data) return null;
    let chat = 0;
    let count = homes;
    let tone: HomeSeverity | null = null;
    for (const c of data.chats.values()) chat += c.unread;
    for (const i of data.inboxes.values()) {
      count += i.badge.count;
      if (i.badge.tone === 'bad' || (i.badge.tone && !tone)) tone = i.badge.tone;
    }
    return { chat, inbox: { count, tone } };
  }, [data, homes]);
}
