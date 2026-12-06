import type { QueryClient } from '@tanstack/query-core';
import {
  type Bootstrap,
  type Conversation,
  type ConversationSummary,
  conversationLabel,
  conversationLink,
} from '@whombat/core';
import { sidebarSummaries } from '../conversations';
import { cachedData } from './cache';

export function patchSummary<S extends ConversationSummary>(s: S, c: Conversation): S {
  if (s.title === c.title && s.slug === c.slug && s.lastMessageAt === c.lastMessageAt) {
    return s;
  }
  return {
    ...s,
    title: c.title,
    slug: c.slug,
    lastMessageAt: c.lastMessageAt,
  };
}

export function newSummary(c: Conversation): ConversationSummary {
  return {
    id: c.id,
    kind: c.kind,
    slug: c.slug,
    title: c.title,
    link: conversationLink(c),
    unread: 0,
    mentions: 0,
    prNumber: c.prNumber,
    lastMessageAt: c.lastMessageAt,
  };
}

export function conversationTitleOf(qc: QueryClient, conversationId: string | null): string | null {
  if (!conversationId) return null;
  for (const { data } of cachedData<Bootstrap>(qc, 'conversations.bootstrap')) {
    const s = sidebarSummaries(data.sidebar).find((x) => x.id === conversationId);
    if (s) return conversationLabel(s);
  }
  return null;
}
