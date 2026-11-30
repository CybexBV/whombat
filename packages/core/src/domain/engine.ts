/**
 * The engine a turn runs on (docs/digger/plan.md): Hermes Agent, the engine every turn ran on so far, or Digger,
 * Whombat's own engine, which runs the owner's private Chat while the developer setting is on. The engine is chosen per
 * thread, apart from the model provider: a Digger thread still runs on a Claude route.
 */
import { z } from 'zod';

export const AGENT_ENGINES = ['hermes', 'digger'] as const;
export const AgentEngine = z.enum(AGENT_ENGINES);
export type AgentEngine = z.infer<typeof AgentEngine>;

/** What a thread, a dispatch or a runner that names no engine means: Hermes, as before Digger existed. */
export const DEFAULT_AGENT_ENGINE: AgentEngine = 'hermes';

/** How a Digger session id starts, as a Hermes one starts with `hermes:`. */
export const DIGGER_SESSION_PREFIX = 'digger:';

/** Whether a provider session id names a Digger session. */
export function isDiggerSessionId(id: string | null | undefined): boolean {
  return (
    typeof id === 'string' && id.startsWith(DIGGER_SESSION_PREFIX) && id.length > DIGGER_SESSION_PREFIX.length
  );
}

/** The engine a stored session id belongs to: Digger's by its prefix, else Hermes's. */
export function engineOfSessionId(id: string | null | undefined): AgentEngine | null {
  if (!id) return null;
  return isDiggerSessionId(id) ? 'digger' : 'hermes';
}
