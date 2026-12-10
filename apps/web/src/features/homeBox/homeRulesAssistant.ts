/**
 * Assistant drafting for a Home box's automations and scenes: Whombat boxes no longer link directly to a Whombat Home
 * box, so this returns null until a Connector bridges them.
 */
import type { homeRulesAssistantAsk } from '@whombat/client/home-box';

export type RulesAssistantAbout = Parameters<typeof homeRulesAssistantAsk>[0];

export interface RulesAssistant {
  /** The assistant's own name (“Dusty”), for Edit with and New with. */
  name: string;
  /** A chat is being started now. */
  pending: boolean;
  /** Starts the chat with its first message, then opens it. */
  ask(about: RulesAssistantAbout): void;
}

export function useRulesAssistant(_burrow: string, _home: string, _enabled: boolean): RulesAssistant | null {
  return null;
}
