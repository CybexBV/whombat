/**
 * A Finance turn's short list of Whombat tools (docs/architecture/finance.md “Finance turns”). Once a turn has the
 * owner's books in view (`runtime/finance-view.ts`: from its start, or from its first Finance call on, which marks it),
 * only `FINANCE_TURN_TOOL_NAMES` run in it, and the posting ones only in its own conversation, the owner's private Chat.
 * Everything else could carry the books out of that Chat: a status, a card or approval, a plan or canvas, a schedule or
 * watch, mail, files, a connection, a helper, a share, a backup. The check is here, where every call of Whombat's tools
 * runs, so no tool can be left out; the engines keep their own tools to the same list.
 */
import {
  FINANCE_TURN_ELSEWHERE,
  FINANCE_TURN_POSTING_TOOLS,
  FINANCE_TURN_REFUSED,
  FINANCE_TURN_TOOL_NAMES,
  type McpToolName,
} from '@whombat/core';
import { loadMessageRow } from '../read/messages';
import type { DispatchRow } from '../runtime/context';
import type { Services } from '../services';

const ALLOWED: ReadonlySet<string> = new Set(FINANCE_TURN_TOOL_NAMES);
const POSTING: ReadonlySet<string> = new Set(FINANCE_TURN_POSTING_TOOLS);

/** Why a Finance turn may not call `name` at all; null when it is on the short list. */
export function financeTurnToolRefusal(name: McpToolName): string | null {
  return ALLOWED.has(name) ? null : FINANCE_TURN_REFUSED;
}

/**
 * Why a Finance turn may not post where this call would (validated input): somewhere other than its own conversation.
 * Null for a post there, and for any tool that doesn't post. A message to reply to that isn't found is left to the tool.
 */
export async function financeTurnPostRefusal(
  services: Pick<Services, 'db'>,
  dispatch: Pick<DispatchRow, 'conversationId'>,
  name: McpToolName,
  input: unknown,
): Promise<string | null> {
  if (!POSTING.has(name)) return null;
  const args = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  let conversationId: unknown = args.conversationId;
  if (name === 'reply_in_thread') {
    const root =
      typeof args.messageId === 'string' ? await loadMessageRow(services.db, args.messageId) : null;
    if (!root) return null;
    conversationId = root.conversationId;
  }
  return conversationId === dispatch.conversationId ? null : FINANCE_TURN_ELSEWHERE;
}
