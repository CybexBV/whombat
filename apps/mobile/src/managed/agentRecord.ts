/**
 * Each Whombat's agent as this phone remembers it (Whombat agent-looks.md): its name and look in the Whombat's record,
 * written when the phone sees them (the open Whombat's bootstrap, All Whombats' pool), and the name the person chose
 * to keep although another of their Whombats' agents has it too (“Keep both”). Only the phone knows the person's other
 * Whombats, so this is where their agents' names and looks are compared. Pure, apart from the registry it is given.
 */
import type { ApplianceRegistry, KnownAppliance } from '@whombat/client/managed';
import type { AgentLook } from '@whombat/core';

/**
 * The record with its agent as seen, or null when it says so already (nothing to write). What wasn't seen (null, or a
 * pool that hasn't read the Whombat yet) keeps what the record had.
 */
export function withAgentSeen(
  record: KnownAppliance,
  seen: { name?: string | null; look?: AgentLook | null },
): KnownAppliance | null {
  const name = seen.name?.trim() || record.assistantName || null;
  const look = seen.look ?? record.assistantLook ?? null;
  if (name === (record.assistantName ?? null) && look === (record.assistantLook ?? null)) return null;
  return { ...record, assistantName: name, assistantLook: look };
}

/** The record with `name` kept, or null when it is kept already. */
export function withKeptAgentName(record: KnownAppliance, name: string): KnownAppliance | null {
  const kept = name.trim();
  if (!kept || record.keptAgentName === kept) return null;
  return { ...record, keptAgentName: kept };
}

/**
 * What `ApplianceRoot` takes to remember the open Whombat's agent in `registry`: each write only when something
 * changed, then `changed` (the app draws again with the new record).
 */
export function agentRecordProps(
  registry: Pick<ApplianceRegistry, 'get' | 'put' | 'list'>,
  device: string,
  changed: () => void,
) {
  const write = (next: KnownAppliance | null) => {
    if (!next) return;
    registry.put(next);
    changed();
  };
  return {
    onAgent: (seen: { name: string | null; look: AgentLook | null }) => {
      const record = registry.get(device);
      if (record) write(withAgentSeen(record, seen));
    },
    onKeepAgentName: (name: string) => {
      const record = registry.get(device);
      if (record) write(withKeptAgentName(record, name));
    },
    knownWhombats: (): readonly KnownAppliance[] => registry.list(),
  };
}
