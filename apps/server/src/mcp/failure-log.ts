/**
 * What the log keeps of a Whombat tool's unexpected failure. A Vault or Finance tool's is its kind only: what such a call
 * touched (a secret, the owner's books) may be in the error's message, and the box's log is no place for it.
 */
import { FINANCE_TOOL_NAMES, VAULT_SELF_SERVE_TOOL_NAMES } from '@whombat/core';

const KIND_ONLY_TOOLS: ReadonlySet<string> = new Set<string>([
  ...VAULT_SELF_SERVE_TOOL_NAMES,
  ...FINANCE_TOOL_NAMES,
]);

export function toolFailureLog(tool: string, err: unknown): { err: unknown; tool: string } {
  return KIND_ONLY_TOOLS.has(tool) ? { err: err instanceof Error ? err.name : 'error', tool } : { err, tool };
}
