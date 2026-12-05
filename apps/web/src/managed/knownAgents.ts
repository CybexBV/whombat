/**
 * The person's Whombats' agents as this browser remembers them (Whombat docs/decisions/agent-looks.md): each Whombat's
 * agent's name and look, kept with the Whombat in the registry when its bootstrap is read, and the name the person chose
 * to keep although another Whombat's agent has it too. A box never knows the person's other Whombats, so only the app
 * can tell when two agents share a name or a look.
 */
import type { KnownAgentOf } from '@whombat/client';
import type { ApplianceRegistry } from '@whombat/client/managed';
import type { AgentLook } from '@whombat/core';

export interface ManagedAgents {
  /** Every Whombat this browser remembers, with its agent (this one included). The same array until something changed. */
  list(): readonly KnownAgentOf[];
  /** Remembers a Whombat's agent as its bootstrap says it; nothing is written when it is the same. */
  remember(device: string, agent: { assistantName: string; assistantLook: AgentLook }): void;
  /** “Keep both”: this Whombat's agent keeps `name` although another Whombat's agent is called that too. */
  keepName(device: string, name: string): void;
  /** Called after a change made through this object. */
  subscribe(listener: () => void): () => void;
}

const made = new WeakMap<ApplianceRegistry, ManagedAgents>();

/** The registry's agents; one object per registry, so every screen hears the same changes. */
export function registryAgents(registry: ApplianceRegistry): ManagedAgents {
  const existing = made.get(registry);
  if (existing) return existing;
  const listeners = new Set<() => void>();
  let last: { key: string; list: readonly KnownAgentOf[] } | null = null;
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  const write = (device: string, change: Partial<KnownAgentOf>) => {
    const known = registry.get(device);
    if (!known) return;
    try {
      registry.put({ ...known, ...change });
    } catch {
      // The same record with its own pin: nothing that could be refused. Left as it was if it ever is.
      return;
    }
    notify();
  };
  const agents: ManagedAgents = {
    list() {
      const list = registry.list().map(
        (a): KnownAgentOf => ({
          device: a.device,
          name: a.name ?? null,
          assistantName: a.assistantName ?? null,
          assistantLook: a.assistantLook ?? null,
          keptAgentName: a.keptAgentName ?? null,
        }),
      );
      // A stable answer while nothing changed: screens read it on every render.
      const key = JSON.stringify(list);
      if (last?.key === key) return last.list;
      last = { key, list };
      return list;
    },
    remember(device, { assistantName, assistantLook }) {
      const known = registry.get(device);
      if (!known || (known.assistantName === assistantName && known.assistantLook === assistantLook)) return;
      write(device, { assistantName, assistantLook });
    },
    keepName(device, name) {
      if (registry.get(device)?.keptAgentName === name) return;
      write(device, { keptAgentName: name });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  made.set(registry, agents);
  return agents;
}
