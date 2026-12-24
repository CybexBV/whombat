/**
 * Which T3 Code reports the person opened with “More detail” (job-result.md). Opened stays opened for the rest of the
 * session, wherever the message shows (the room, its thread, after scrolling away), and nothing about it reaches the
 * server. Messages themselves always show whole (Whombat reply-fold.md). Pure; web and phone share it.
 */
const opened = new Set<string>();
const listeners = new Set<() => void>();

/** Whether the person opened this message's report in this session. */
export function isReplyOpen(messageId: string): boolean {
  return opened.has(messageId);
}

/** Opens a message's report or closes it again; every place showing it follows. */
export function setReplyOpen(messageId: string, open: boolean): void {
  if (opened.has(messageId) === open) return;
  if (open) opened.add(messageId);
  else opened.delete(messageId);
  for (const listener of [...listeners]) listener();
}

/** Called whenever a report opens or closes (for `useSyncExternalStore`). */
export function subscribeReplyFold(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
