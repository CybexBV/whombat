/**
 * The agent's look on the web (Whombat docs/decisions/agent-looks.md): every picture of a Whombat's agent shows that
 * agent's own look (Dusty or one of his friends), and what the person's other Whombats' agents are called and look like
 * (as this browser remembers them) is what the look picker, the name ideas and the name clash notice compare with.
 */
import { AgentLookProvider } from '@whombat/avatars/look-context';
import type { KnownAgentOf } from '@whombat/client';
import { useTheAgent } from '@whombat/client/react';
import { type AgentLook, agentLookOf } from '@whombat/core';
import { type ReactNode, useCallback, useSyncExternalStore } from 'react';
import { useManaged } from '../../app/providers';

/** The look of a Whombat's agent: its own once the bootstrap is read, Dusty until then. */
export function useAgentLookOf(burrow: string): AgentLook {
  return agentLookOf(useTheAgent(burrow).agent);
}

/** Every picture of the agent below shows this Whombat's agent's look. */
export function BurrowAgentLook({ burrow, children }: { burrow: string; children: ReactNode }) {
  return <AgentLookProvider value={useAgentLookOf(burrow)}>{children}</AgentLookProvider>;
}

export interface KnownAgents {
  /** This Whombat's device; null outside the hosted app (fixtures, tests), where no other Whombat is known. */
  device: string | null;
  /** The person's Whombats with their agents as this browser remembers them, this one included. */
  boxes: readonly KnownAgentOf[];
  /** “Keep both”: don't ask about this name again while this Whombat's agent keeps it. */
  keepName(name: string): void;
}

const NONE: readonly KnownAgentOf[] = [];
const noSubscribe = () => () => {};
const noBoxes = () => NONE;

/** The person's Whombats' agents as this browser remembers them (none outside the hosted app). */
export function useKnownAgents(): KnownAgents {
  const managed = useManaged();
  const agents = managed?.agents;
  const device = managed?.applianceId ?? null;
  const boxes = useSyncExternalStore(
    agents?.subscribe ?? noSubscribe,
    agents?.list ?? noBoxes,
    agents?.list ?? noBoxes,
  );
  const keepName = useCallback(
    (name: string) => {
      if (agents && device) agents.keepName(device, name);
    },
    [agents, device],
  );
  return { device, boxes, keepName };
}
