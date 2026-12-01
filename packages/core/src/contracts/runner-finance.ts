/**
 * A turn with the owner's books open (Whombat finance.md, “Finance turns”): what it may still do. The server refuses the
 * rest of Whombat's tools when such a turn calls them, and the engines refuse their own (`DispatchContext.financeTurn`
 * from the turn's start, the tool policy's `privateTools.allow` from its first Finance call on).
 */
import type { McpToolName } from './mcp.js';
import { FINANCE_TOOL_NAMES } from './mcp-finance.js';

/**
 * Whombat's tools a Finance turn may call: Finance's own, posting in its own conversation (the owner's private Chat),
 * reading that conversation and searching (both keep Finance's answers private), and the three that do nothing there
 * (`report_done`, `report_change`, `set_chat_title`). Everything else could carry the books somewhere else.
 */
export const FINANCE_TURN_TOOL_NAMES: readonly McpToolName[] = [
  ...FINANCE_TOOL_NAMES,
  'post_message',
  'reply_in_thread',
  'post_card',
  'read_conversation',
  'search',
  'report_done',
  'report_change',
  'set_chat_title',
];

/** Of those, the tools that post: only in the turn's own conversation. */
export const FINANCE_TURN_POSTING_TOOLS: readonly McpToolName[] = [
  'post_message',
  'reply_in_thread',
  'post_card',
];

/** What the agent reads when a Finance turn calls anything else (the agent's text, never shown in the chat). */
export const FINANCE_TURN_REFUSED =
  'This chat has the owner’s books open, so only Finance’s tools and your replies here work now. Answer here; for anything else, ask the owner to start a new chat.';

/** What the agent reads when a Finance turn posts somewhere other than its own conversation. */
export const FINANCE_TURN_ELSEWHERE =
  'This chat has the owner’s books open, so you post only here, in this chat. To share something elsewhere, ask the owner to do it.';
