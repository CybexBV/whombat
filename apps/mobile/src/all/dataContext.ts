/**
 * What All Whombats' lists gathered (`data.tsx`), as the tabs and their badges read it: small, so the tab bar doesn't
 * load the gathering code with the app.
 */
import type { InboxRow, NeedsYouButton, NeedsYouListView } from '@whombat/client';
import type { BoxChannelRead, ChannelGroups, WhombatPoolSnapshot } from '@whombat/client/unified';
import type { HomeSeverity, NeedsYouItem } from '@whombat/core';
import { createContext, useContext, useMemo } from 'react';
import type { ScopeValue } from './scope';

/** One Whombat's Chat in All Whombats. */
export interface ChatList {
  device: string;
  /** Its open threads as its Chat draws them, each with its last activity. */
  rows: readonly { row: InboxRow; at: string }[];
  /** What is unread in its Chat and Feedback: its share of the Chat tab's badge. */
  unread: number;
  /** Unread threads in Chat alone, for Private and the folded group. */
  privateUnread: number;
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

/** The current viewer's channels. Favourites are references into this read, never a copy of it. */
export interface ChannelList extends BoxChannelRead {
  scope: ScopeValue | null;
  failed: boolean;
  loading: boolean;
  refetch(): Promise<unknown>;
  /** No argument folds the group. A channel id or null (Private) toggles a favourite. */
  toggle(channelId?: string | null): void;
}

export interface AllData {
  /** Every Whombat in the pool's order (the person's), the open one among them. */
  devices: readonly string[];
  boxes: readonly WhombatPoolSnapshot[];
  /** The open Whombat. */
  mounted: string;
  channels: ReadonlyMap<string, ChannelList>;
  groups: ChannelGroups;
  chats: ReadonlyMap<string, ChatList>;
  inboxes: ReadonlyMap<string, InboxList>;
}

export const DataContext = createContext<AllData | null>(null);

// A known owner may still be reconnecting. This is only a loading hint, never permission to read.
export function waitingForPrivateChat(data: AllData | null) {
  return data?.boxes.some(
    (box) => box.device !== data.mounted && box.status === 'connecting' && box.viewerRole === 'owner',
  );
}

/** The header and a member's empty list open the same drawer. A visible sidebar needs no opener. */
export const DrawerContext = createContext<{
  expanded: boolean;
  show: (() => void) | null;
  privateBox: string | null;
} | null>(null);

/** The gathered lists while All Whombats is on; null otherwise. */
export function useAllData(): AllData | null {
  return useContext(DataContext);
}

/**
 * The tabs' badges in All Whombats: every Whombat's together; null while All Whombats is off. A home's issues never
 * count here: Whombat Home owns the household's badge.
 */
export function useAllCounts(): { chat: number; inbox: { count: number; tone: HomeSeverity | null } } | null {
  const data = useAllData();
  return useMemo(() => {
    if (!data) return null;
    let chat = data.groups.unread;
    let count = 0;
    let tone: HomeSeverity | null = null;
    for (const c of data.chats.values()) chat += c.unread;
    for (const i of data.inboxes.values()) {
      count += i.badge.count;
      if (i.badge.tone === 'bad' || (i.badge.tone && !tone)) tone = i.badge.tone;
    }
    return { chat, inbox: { count, tone } };
  }, [data]);
}
