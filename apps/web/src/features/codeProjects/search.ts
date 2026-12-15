/**
 * The Projects place's addresses (Whombat docs/decisions/projects-place.md): a project's page keeps a thread of its chat
 * open beside it (`?thread=<msgId>`, where an Inbox question asked there opens) and the Start something drawer
 * (`?start=1`). The router reads them without loading the place's screens.
 */

export interface ProjectSearch {
  /** A thread of the project chat, open in Dusty's panel. */
  thread?: string;
  /** The Start something drawer is open. */
  start?: 1;
}

export function validateProjectSearch(raw: Record<string, unknown>): ProjectSearch {
  const thread =
    typeof raw.thread === 'string' && /^msg_[A-Za-z0-9_-]{1,64}$/.test(raw.thread) ? raw.thread : undefined;
  const start = raw.start === 1 || raw.start === '1' || raw.start === true ? (1 as const) : undefined;
  return { ...(thread ? { thread } : {}), ...(start ? { start } : {}) };
}

/** The project's address as the router takes it (`cdp_…`). */
export function validProjectId(id: string): boolean {
  return /^cdp_[A-Za-z0-9_-]{1,64}$/.test(id);
}
