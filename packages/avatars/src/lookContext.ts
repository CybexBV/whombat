/**
 * Which look the agent on screen has, for every picture of it below: an app sets it once from its Whombat's agent, and
 * a view of another Whombat (All Whombats) sets that one's around its rows. Without a provider: Dusty. React only (no
 * DOM), so the web and the phones share it.
 */
import { createContext, useContext } from 'react';
import { type AvatarLook, DEFAULT_AVATAR_LOOK } from './looks';

export const AgentLookContext = createContext<AvatarLook>(DEFAULT_AVATAR_LOOK);
export const AgentLookProvider = AgentLookContext.Provider;

/** The look of the agent whose pictures this part of the screen shows. */
export function useAgentLook(): AvatarLook {
  return useContext(AgentLookContext);
}
