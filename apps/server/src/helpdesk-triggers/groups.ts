/**
 * The help desks' group names, by connection (docs/decisions/freshworks.md): a trigger may name a group, and every item
 * says its ticket's group. Freshservice lists a workspace's groups only when asked for that workspace, and no
 * workspace's list shows the groups of the whole account (managed service providers), so a group not on a list is
 * asked for by its id.
 */
import type { Budget } from './budget';
import { type Desk, DeskProblem, type DeskTicket, PAGE_CREDITS } from './client';

/** How long the groups' names are kept, and how soon a group not on the list is looked for again. */
const GROUPS_FRESH_MS = 60 * 60_000;
const GROUPS_MISSING_MS = 5 * 60_000;

/** A connection's groups as known: each workspace's list when last read ('' for none), and names by group id. */
interface Groups {
  lists: Map<string, number>;
  /**
   * Null: a group the help desk doesn't have (gone); `forbidden`: the 403 of a group the key's agent isn't let see,
   * which says nothing about its name.
   */
  names: Map<string, { name: string | null; at: number; forbidden?: DeskProblem }>;
}

/** The help desk didn't let the key's agent see it (a 403). */
const isForbidden = (err: unknown): err is DeskProblem =>
  err instanceof DeskProblem && err.code === 'forbidden';

/**
 * A read of the groups, null where the help desk doesn't have it (gone), or, with `orNull`, where it didn't let the
 * key's agent see it. A refused key (a 401) is the whole connection's problem, so it goes on up.
 */
async function unlessGone<T>(read: () => Promise<T>, orNull = (_: unknown) => false): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    if (err instanceof DeskProblem && (err.code === 'not_found' || err.code === 'rejected')) return null;
    if (orNull(err)) return null;
    throw err;
  }
}

export class GroupNames {
  readonly #groups = new Map<string, Groups>();
  constructor(private readonly now: () => number) {}

  /**
   * A ticket's group name: from the names kept (an hour; a group not found, five minutes), else from its workspace's
   * list of groups (the first page, read again hourly), else asked for by its id: a group past that page, or one of
   * the whole account. Null when the help desk doesn't have the group; undefined when it can't be told now (the
   * budget), so a ticket waiting on it is looked at again next time instead of passed by. Throws the help desk's
   * `forbidden` when it doesn't let the key's agent see the group (kept five minutes), and any other failure, as
   * neither says the group's name. `borrow` as for the ticket.
   */
  async of(
    id: string,
    desk: Desk,
    ticket: DeskTicket,
    budget: Budget,
    borrow: boolean,
  ): Promise<string | null | undefined> {
    const groupId = ticket.groupId;
    if (!groupId) return null;
    const groups = this.#groups.get(id) ?? { lists: new Map(), names: new Map() };
    this.#groups.set(id, groups);
    const now = this.now();
    const kept = groups.names.get(groupId);
    if (kept && now - kept.at < (kept.name === null ? GROUPS_MISSING_MS : GROUPS_FRESH_MS)) {
      if (kept.forbidden) throw kept.forbidden;
      return kept.name;
    }
    // An old name still says more than none while the budget is spent.
    const meanwhile = kept?.name ?? undefined;
    const workspace = ticket.workspaceId ?? '';
    const listed = groups.lists.get(workspace);
    if (listed === undefined || now - listed >= GROUPS_FRESH_MS) {
      if (!budget.allows(PAGE_CREDITS, borrow)) return meanwhile;
      // A list the key's agent isn't let see may still leave the group itself to read.
      const list = await unlessGone(() => desk.groups(workspace || null, 1), isForbidden);
      groups.lists.set(workspace, now);
      for (const [k, name] of list?.names ?? []) groups.names.set(k, { name, at: now });
      const name = list?.names.get(groupId);
      if (name !== undefined) return name;
    }
    if (!budget.allows(PAGE_CREDITS, borrow)) return meanwhile;
    const name = await unlessGone(() => desk.group(groupId)).catch((err: unknown) => {
      if (isForbidden(err)) groups.names.set(groupId, { name: null, at: now, forbidden: err });
      throw err;
    });
    groups.names.set(groupId, { name, at: now });
    return name;
  }

  /** Forgets the connections nothing listens to any more. */
  keepOnly(listened: ReadonlyMap<string, unknown>): void {
    for (const id of this.#groups.keys()) if (!listened.has(id)) this.#groups.delete(id);
  }
}
