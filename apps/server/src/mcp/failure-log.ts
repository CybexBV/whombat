/**
 * What the log keeps of a Whombat tool's unexpected failure. A Vault, Finance or project tool's is its kind only: what such a call
 * touched (a secret, the owner's books) may be in the error's message, and the box's log is no place for it.
 */
import { FINANCE_TOOL_NAMES, PROJECT_TOOL_NAMES, VAULT_SELF_SERVE_TOOL_NAMES } from '@whombat/core';

const KIND_ONLY_TOOLS: ReadonlySet<string> = new Set<string>([
  ...VAULT_SELF_SERVE_TOOL_NAMES,
  ...FINANCE_TOOL_NAMES,
  // A project's words are the person's plans.
  ...PROJECT_TOOL_NAMES,
  'project_memory_update',
]);

/** `financeTurn`: the call is a Finance turn's, whose every tool may hold the owner's books (`mcp/finance-turn.ts`). */
export function toolFailureLog(
  tool: string,
  err: unknown,
  financeTurn = false,
): { err: unknown; tool: string } {
  return financeTurn || KIND_ONLY_TOOLS.has(tool)
    ? { err: err instanceof Error ? err.name : 'error', tool }
    : { err, tool };
}
