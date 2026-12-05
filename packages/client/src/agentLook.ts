/**
 * The agent's look in the apps (Whombat docs/decisions/agent-looks.md): its colours, and what the person's other
 * Whombats' agents are already called and look like, which only the app knows (a box never knows the others). Shared
 * by the web and the phone.
 */
import {
  type AgentLook,
  agentLookCharacter,
  agentNameTaken,
  DEFAULT_AGENT_LOOK,
  type TakenAgents,
} from '@whombat/core';

/** The chip behind the agent's picture where a surface wants one: its look's colour at 14%. */
export function agentLookBackground(look?: AgentLook | null): string {
  return `color-mix(in srgb, ${agentLookAccent(look)} 14%, transparent)`;
}

/** The agent's own colour, where a surface marks it (a canvas cursor, a border, a picked tile): its look's. */
export function agentLookAccent(look?: AgentLook | null): string {
  return agentLookCharacter(look ?? DEFAULT_AGENT_LOOK).accent;
}

/** One of the person's Whombats as the app remembers it (the registry, or the session pool's snapshot). */
export interface KnownAgentOf {
  device: string;
  /** The Whombat's own name. */
  name?: string | null;
  assistantName?: string | null;
  assistantLook?: AgentLook | null;
  /** The agent name the person kept although another Whombat's agent has it too. */
  keptAgentName?: string | null;
}

/** What the person's other Whombats' agents use, leaving out `device` (this one). */
export function takenAgentsOf(
  boxes: readonly KnownAgentOf[],
  device: string | null | undefined,
): TakenAgents {
  const others = boxes.filter((b) => b.device !== device);
  return {
    names: others.map((b) => b.assistantName?.trim()).filter((n): n is string => !!n),
    looks: others.map((b) => b.assistantLook).filter((l): l is AgentLook => !!l),
  };
}

/** The first other Whombat whose agent is called `name`, for “Home already has a Dusty.”; null when none is. */
export function whombatWithAgentName(
  boxes: readonly KnownAgentOf[],
  device: string | null | undefined,
  name: string,
): KnownAgentOf | null {
  if (!name.trim()) return null;
  return (
    boxes.find(
      (b) => b.device !== device && !!b.assistantName && agentNameTaken(name, { names: [b.assistantName] }),
    ) ?? null
  );
}

/** The first other Whombat whose agent has `look`, for the look picker's “On Home”. */
export function whombatWithAgentLook(
  boxes: readonly KnownAgentOf[],
  device: string | null | undefined,
  look: AgentLook,
): KnownAgentOf | null {
  return boxes.find((b) => b.device !== device && b.assistantLook === look) ?? null;
}

/**
 * Whether to ask about this Whombat's agent's name: another of the person's Whombats has an agent of the same name, and
 * the person hasn't chosen to keep this name (“Keep both”). The other Whombat, or null when there is nothing to ask.
 */
export function agentNameClash(here: KnownAgentOf, boxes: readonly KnownAgentOf[]): KnownAgentOf | null {
  const name = here.assistantName?.trim();
  if (!name) return null;
  if (here.keptAgentName && agentNameTaken(name, { names: [here.keptAgentName] })) return null;
  return whombatWithAgentName(boxes, here.device, name);
}
