import { z } from 'zod';

/**
 * Providers that run agent turns: Claude Code (`claude`), ChatGPT (`codex`), or an OpenAI-compatible model on the
 * person's network (`local`).
 */
export const AGENT_PROVIDERS = ['claude', 'codex', 'local'] as const;
export const AgentProvider = z.enum(AGENT_PROVIDERS);
export type AgentProvider = z.infer<typeof AgentProvider>;
