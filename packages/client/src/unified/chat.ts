import { burrowAccentOf, type ConversationSummary } from '@whombat/core';
import { badgeOfSnapshot } from './inbox';
import { unifiedWords } from './purpose';
import type { UnifiedChatRow, UnifiedFilterChip, WhombatPoolSnapshot } from './types';

function roomLabelOf(conversation: ConversationSummary, privateRoomLabel: string): string {
  if (conversation.kind === 'dm') {
    const trimmed = conversation.title.trim();
    if (!trimmed || trimmed.toLowerCase() === 'direct' || trimmed.toLowerCase() === 'private') {
      return privateRoomLabel;
    }
    return trimmed;
  }
  if (conversation.kind === 'channel') {
    const title = conversation.title.trim();
    return title.startsWith('#') ? title : `#${title || conversation.slug}`;
  }
  return conversation.title.trim() || conversation.slug;
}

function timestampMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? 0 : t;
}

export interface UnifiedChatModel {
  rows: UnifiedChatRow[];
  totalUnread: number;
  chips: UnifiedFilterChip[];
  emptyText: string;
}

/**
 * Merges open conversations across every Whombat in the session pool into a single Unified Chat list,
 * sorted by most recent activity, with each row clearly tagged with its Whombat pill and room name.
 */
export function buildUnifiedChat(
  boxes: readonly WhombatPoolSnapshot[],
  options: { filterDeviceId?: string | null; locale?: string | null } = {},
): UnifiedChatModel {
  const filter = options.filterDeviceId ?? null;
  const w = unifiedWords(options.locale);

  const allRows: UnifiedChatRow[] = [];
  const unreadByDevice = new Map<string, number>();

  for (const box of boxes) {
    const badge = badgeOfSnapshot(box);
    const homeByConversation = new Map(box.homeChats.map((c) => [c.conversationId, c]));
    let unread = 0;

    for (const conversation of box.conversations) {
      unread += conversation.unread;
      const homeChat = homeByConversation.get(conversation.id) ?? null;
      const sortAt = conversation.lastMessageAt ?? homeChat?.at ?? box.updatedAt ?? '';
      allRows.push({
        key: `${box.device}:${conversation.id}`,
        whombat: badge,
        conversation,
        roomLabel: roomLabelOf(conversation, w.chat.privateRoom),
        assistantName: box.assistantName,
        activityState: homeChat?.state ?? null,
        step: homeChat?.step ?? null,
        sortAt,
      });
    }
    unreadByDevice.set(box.device, unread);
  }

  allRows.sort((a, b) => {
    const timeDiff = timestampMs(b.sortAt) - timestampMs(a.sortAt);
    if (timeDiff !== 0) return timeDiff;
    if (a.conversation.unread !== b.conversation.unread) return b.conversation.unread - a.conversation.unread;
    return a.whombat.name.localeCompare(b.whombat.name);
  });

  const rows = filter ? allRows.filter((r) => r.whombat.device === filter) : allRows;
  const totalUnread = [...unreadByDevice.values()].reduce((sum, n) => sum + n, 0);

  const chips: UnifiedFilterChip[] = [
    {
      device: null,
      label: w.chat.filterAll,
      count: totalUnread,
      purpose: null,
      accent: null,
      status: null,
      selected: filter === null,
    },
    ...boxes.map((box) => ({
      device: box.device,
      label: box.name,
      count: unreadByDevice.get(box.device) ?? 0,
      purpose: box.purpose,
      accent: burrowAccentOf({ purpose: box.purpose, accent: box.accent }),
      status: box.status,
      selected: filter === box.device,
    })),
  ];

  const filteredBox = filter ? boxes.find((b) => b.device === filter) : null;
  const emptyText = filteredBox ? w.chat.emptyFiltered(filteredBox.name) : w.chat.emptyAll;

  return { rows, totalUnread, chips, emptyText };
}

/** Explicit composer placeholder naming the target Whombat and room so replies never land in the wrong box. */
export function unifiedReplyPlaceholder(
  row: Pick<UnifiedChatRow, 'whombat' | 'roomLabel' | 'assistantName'>,
  locale?: string | null,
): string {
  return unifiedWords(locale).chat.replyPlaceholder(row.whombat.name, row.roomLabel, row.assistantName);
}
