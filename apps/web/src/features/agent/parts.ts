/**
 * The older agent settings addresses (`?tab=agent&part=…`, `&key=`): which parts they named, so a saved link still lands
 * on the page that has that part now (docs/decisions/settings-pages.md). Pure.
 */

/** The parts the assistant's own settings page once had, before its settings became pages of Settings' list. */
export type AgentPart = 'profile' | 'model' | 'keys' | 'notes' | 'services' | 'schedules' | 'spend';

const PART_KEYS = new Set<string>(['model', 'keys', 'notes', 'services', 'schedules', 'spend']);

/** `&part=` of an older `?tab=agent` address: a part other than Name and character; anything else is dropped. */
export function validateAgentPart(raw: unknown): Exclude<AgentPart, 'profile'> | undefined {
  return typeof raw === 'string' && PART_KEYS.has(raw) ? (raw as Exclude<AgentPart, 'profile'>) : undefined;
}

/** `&key=`: a key row What it may do scrolls to and highlights (a skill's “Turn on …” link). */
export function validateAgentKey(raw: unknown): string | undefined {
  return typeof raw === 'string' && /^[a-z][a-z0-9._-]{0,63}$/.test(raw) ? raw : undefined;
}
