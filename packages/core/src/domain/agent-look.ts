/**
 * How the agent looks (Whombat docs/decisions/agent-looks.md): Dusty or one of his four friends. Someone with several
 * Whombats gives each one's agent its own look and name, so they can tell them apart in All Whombats, the name menu and
 * their notifications. The look only chooses the pictures; the stored face (`AgentFace`) stays the way of talking.
 *
 * Name suggestions are pure: the apps pass the names and looks the person's other Whombats already use, which only they
 * know (a box never knows about the others).
 */
import { z } from 'zod';
import type { BurrowPurpose } from './purpose.js';

/** The characters, Dusty first. Each id is the character's own name in lower case. */
export const AGENT_LOOKS = ['dusty', 'penny', 'clover', 'bram', 'romy'] as const;
export const AgentLook = z.enum(AGENT_LOOKS);
export type AgentLook = z.infer<typeof AgentLook>;

/** The look an agent has until someone picks another, and the one an older box's agent reads as. */
export const DEFAULT_AGENT_LOOK: AgentLook = 'dusty';

/**
 * A look as an answer carries it: missing (an older box) or one this version doesn't know (a newer box's) reads as
 * Dusty's, so an app never fails on it.
 */
export const AgentLookRead = AgentLook.catch(DEFAULT_AGENT_LOOK);

/** The agent's look: its own, else Dusty's. */
export function agentLookOf(agent: { look?: AgentLook | null | undefined } | null | undefined): AgentLook {
  const look = agent?.look;
  return look && (AGENT_LOOKS as readonly string[]).includes(look) ? look : DEFAULT_AGENT_LOOK;
}

/** One character: its own name, its colour and the kinds of Whombat it suits best (any look fits any Whombat). */
export interface AgentLookCharacter {
  look: AgentLook;
  /** The name it was painted as, the first name suggested with it. */
  name: string;
  /** More names that go with it, in the order suggested. */
  names: readonly string[];
  /** Its clothes' colour, for a chip or a ring (the same in both themes). */
  accent: string;
  /** The Whombats it suits best, for the suggestion when nothing else decides. */
  purposes: readonly BurrowPurpose[];
}

export const AGENT_LOOK_CHARACTERS: readonly AgentLookCharacter[] = [
  { look: 'dusty', name: 'Dusty', names: [], accent: '#8f7fc9', purposes: ['home', 'general'] },
  { look: 'penny', name: 'Penny', names: ['Nell', 'Mabel'], accent: '#6eaa50', purposes: ['finance'] },
  { look: 'clover', name: 'Clover', names: ['Fleur', 'Wren'], accent: '#3fa0a6', purposes: ['helpdesk'] },
  { look: 'bram', name: 'Bram', names: ['Rocco', 'Otis'], accent: '#c8642e', purposes: ['homelab'] },
  { look: 'romy', name: 'Romy', names: ['Juno', 'Tess'], accent: '#c2414f', purposes: ['software'] },
];

/** A look's character. */
export function agentLookCharacter(look: AgentLook): AgentLookCharacter {
  return (
    AGENT_LOOK_CHARACTERS.find((c) => c.look === look) ?? (AGENT_LOOK_CHARACTERS[0] as AgentLookCharacter)
  );
}

/** Names that fit any look, offered after the look's own. */
export const AGENT_NAME_POOL = [
  'Moss',
  'Fern',
  'Maple',
  'Toffee',
  'Pebble',
  'Sprout',
  'Olive',
  'Aster',
  'Wattle',
  'Linden',
] as const;

/** The look a Whombat of this purpose suggests first: Dusty for a home or anything else. */
export function lookForPurpose(purpose: BurrowPurpose | null | undefined): AgentLook {
  if (!purpose) return DEFAULT_AGENT_LOOK;
  return AGENT_LOOK_CHARACTERS.find((c) => c.purposes.includes(purpose))?.look ?? DEFAULT_AGENT_LOOK;
}

/** What the person's other Whombats already use, as the app knows it. */
export interface TakenAgents {
  /** Their agents' names (compared without case). */
  names?: readonly string[];
  /** Their agents' looks. */
  looks?: readonly AgentLook[];
}

const key = (name: string) => name.trim().toLowerCase();

/**
 * The look to suggest for a Whombat: the one its purpose suits, else Dusty, unless another of the person's Whombats
 * has it already; then the first look nobody has yet (in `AGENT_LOOKS` order). When all five are taken, the purpose's.
 */
export function suggestAgentLook(
  purpose: BurrowPurpose | null | undefined,
  taken: TakenAgents = {},
): AgentLook {
  const used = new Set(taken.looks ?? []);
  const wanted = lookForPurpose(purpose);
  if (!used.has(wanted)) return wanted;
  return AGENT_LOOKS.find((look) => !used.has(look)) ?? wanted;
}

/**
 * Up to `count` names to offer for an agent of this look: the look's own name first, then its other names, then the
 * pool, skipping every name another of the person's Whombats already uses and `current` (the name it has now).
 */
export function suggestAgentNames(
  look: AgentLook,
  taken: TakenAgents = {},
  options: { count?: number; current?: string | null } = {},
): string[] {
  const count = options.count ?? 3;
  const skip = new Set((taken.names ?? []).map(key));
  if (options.current) skip.add(key(options.current));
  const character = agentLookCharacter(look);
  const out: string[] = [];
  for (const name of [character.name, ...character.names, ...AGENT_NAME_POOL]) {
    if (out.length >= count) break;
    if (skip.has(key(name)) || out.some((n) => key(n) === key(name))) continue;
    out.push(name);
  }
  return out;
}

/** Whether another of the person's Whombats has an agent called `name` (compared without case). */
export function agentNameTaken(name: string, taken: TakenAgents): boolean {
  const wanted = key(name);
  return (taken.names ?? []).some((n) => key(n) === wanted);
}
