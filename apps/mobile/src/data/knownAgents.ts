/**
 * The person's Whombats' agents as this phone knows them (Whombat agent-looks.md): what each is called and looks like,
 * for the name ideas, the look tiles' “On Home” and the notice when two of them share a name. Only the app knows the
 * person's other Whombats (a box never does): the registry remembers each agent as the phone last saw it, and All
 * Whombats' pool says it live for the Whombats it has read. Pure.
 */
import { agentNameClash, type KnownAgentOf } from '@whombat/client';
import type { AgentLook } from '@whombat/core';

/** What the pool says of a Whombat's agent (`WhombatPoolSnapshot`). */
export interface PooledAgent {
  device: string;
  assistantName: string | null;
  assistantLook?: AgentLook | null;
}

/** The registry's records with the pool's live word where it has one; what the pool doesn't know yet stays. */
export function knownAgentsOf(
  records: readonly KnownAgentOf[],
  pool: readonly PooledAgent[] = [],
): KnownAgentOf[] {
  const live = new Map(pool.map((p) => [p.device, p]));
  return records.map((r) => {
    const p = live.get(r.device);
    if (!p) return r;
    return {
      ...r,
      assistantName: p.assistantName?.trim() || r.assistantName || null,
      assistantLook: p.assistantLook ?? r.assistantLook ?? null,
    };
  });
}

/** A Whombat's name to show for it: its own, else its device id (a record from before it had one). */
export function whombatNameOf(box: Pick<KnownAgentOf, 'device' | 'name'>): string {
  return box.name?.trim() || box.device;
}

/**
 * Whether to ask about this Whombat's agent's name: another of the person's Whombats has an agent of the same name and
 * the person didn't keep this one (“Keep both”). The other Whombat's name, or null.
 */
export function agentNameClashHere(input: {
  device: string | null;
  /** The agent's name as this Whombat's bootstrap has it now. */
  agentName: string | null | undefined;
  boxes: readonly KnownAgentOf[];
}): string | null {
  const { device, agentName, boxes } = input;
  if (!device || !agentName?.trim()) return null;
  const record = boxes.find((b) => b.device === device);
  const other = agentNameClash(
    { device, assistantName: agentName, keptAgentName: record?.keptAgentName ?? null },
    boxes,
  );
  return other ? whombatNameOf(other) : null;
}
