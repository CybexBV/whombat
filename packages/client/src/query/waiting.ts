/** What a thread waits for, as the Threads lists show it (`waiting`): when a realtime frame may change it. */
import type { InfiniteData, QueryClient } from '@tanstack/query-core';
import type { Message } from '@whombat/core';
import { cachedData } from './cache';
import { type CalmRefetches, invalidateCalmly } from './calm';

/** Cards that make their thread wait for the person while they are open (the server's `waitingThreads`). */
const WAITING_CARDS: ReadonlySet<string> = new Set(['approval', 'guide', 'feature_request']);

/**
 * Whether a message may change what its thread waits for: the agent asking something, a card the person answers, a
 * reply in a thread a list shows waiting (it may answer it), or that thread's own first message. Only the server knows
 * its rules (a week unanswered, cards elsewhere), so the lists read again rather than guess.
 */
export function changesWaiting(qc: QueryClient, m: Message): boolean {
  if (m.asks || (m.card && WAITING_CARDS.has(m.card.kind))) return true;
  // A thread's first message that stopped asking (the person ignored its question) changes its own row.
  const root = m.threadRootId ?? m.id;
  for (const id of ['chats.threads', 'channels.threads'])
    for (const { data } of cachedData<InfiniteData<{ threads: { rootId: string; waiting?: boolean }[] }>>(
      qc,
      id,
    ))
      if ('pages' in data && data.pages.some((p) => p.threads.some((t) => t.rootId === root && t.waiting)))
        return true;
  return false;
}

/** The threads lists read again, at most once a window, for what waits in them. */
export function invalidateWaiting(qc: QueryClient, calm: CalmRefetches): void {
  invalidateCalmly(qc, calm, 'chats.threads');
  invalidateCalmly(qc, calm, 'channels.threads');
}
