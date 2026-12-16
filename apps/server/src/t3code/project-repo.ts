/**
 * The repository a T3 Code thread works in, kept on its watch (`t3_watches.repo`) so the Whombat thread it was handed
 * from shows that repository's icon from the start, not Dusty's face until a pull request names one
 * (`chats/thread-repo.ts`). T3 Code knows it per project, from the checkout's origin: a thread the agent starts is
 * looked up at once from the project it starts in, and a housekeeping job looks up the others (older hand-overs, a
 * launch whose lookup failed) a few at a time.
 */
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { projectRepoOf } from '../chats/thread-repo';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections, t3Watches } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import type { Services } from '../services';
import { callT3, T3Failure } from '../things/kinds/business/t3code';
import { cachedRead } from '../things/kinds/read';
import { list, rec, str } from '../things/words';

export interface T3ProjectFound {
  id: string;
  title: string;
  root: string;
  /** The GitHub repository (`owner/name`) its checkout's origin is, as T3 Code knows it; null when none. */
  repo: string | null;
}

/** The person's projects in T3 Code (title, folder and repository). */
export async function t3Projects(
  services: Services,
  connection: CatalogConnectionRow,
): Promise<T3ProjectFound[]> {
  const projects = new Map<string, T3ProjectFound>();
  let cursor = 0;
  for (let page = 0; page < 50; page++) {
    const body = rec(
      await callT3(services, connection, 't3_project_list', { limit: 100, ...(cursor ? { cursor } : {}) }),
    );
    if (!Array.isArray(body.projects)) throw new Error('T3 Code returned no project list');
    for (const p of list(body.projects).map(rec)) {
      const id = str(p.id);
      if (!id || p.deletedAt) continue;
      projects.set(id, {
        id,
        title: str(p.title) ?? '',
        root: str(p.workspaceRoot) ?? '',
        repo: projectRepoOf(p),
      });
    }
    const next = body.nextCursor;
    if (next == null) return [...projects.values()];
    if (typeof next !== 'number' || !Number.isSafeInteger(next) || next <= cursor) break;
    cursor = next;
  }
  throw new Error('T3 Code did not finish listing its projects');
}

/** T3 Code's projects change when the person adds one: kept a minute, so lookups are quick but stay current. */
export const PROJECTS_KEEP_MS = 60_000;

/** How many watches are looked up at a time. */
const FILL_PER_PASS = 10;

/** The person's T3 Code projects, read at most once a minute per connection (the prompt picker reads the same). */
export function knownProjects(
  services: Services,
  connection: CatalogConnectionRow,
): Promise<T3ProjectFound[]> {
  return cachedRead(
    services,
    `t3code-projects:${connection.id}`,
    connection,
    () => t3Projects(services, connection),
    PROJECTS_KEEP_MS,
  );
}

/**
 * The repository of one project: `owner/name`, or '' when it has none or T3 Code no longer has it. A project the kept
 * list doesn't have yet (one the person just added) is looked for in a fresh one.
 */
export async function repoOfProject(
  services: Services,
  connection: CatalogConnectionRow,
  projectId: string,
): Promise<string> {
  const kept = (await knownProjects(services, connection)).find((p) => p.id === projectId);
  const found = kept ?? (await t3Projects(services, connection)).find((p) => p.id === projectId);
  return found?.repo ?? '';
}

/** The project a `t3_thread_read` or `t3_thread_launch` answer names (at its top or on its `thread`). */
export function projectIdOf(body: unknown): string | null {
  const r = rec(body);
  return str(r.projectId) ?? str(rec(r.thread).projectId);
}

/**
 * Looks up the repository of watches that don't have one yet, newest first, a few at a time. A thread T3 Code no longer
 * has is marked as having none; when T3 Code can't be asked it stops, and the next run tries again.
 */
export async function fillWatchRepos(services: Services): Promise<void> {
  const { db } = services;
  const rows = await db
    .select({
      connectionId: t3Watches.connectionId,
      threadId: t3Watches.threadId,
      connection: catalogConnections,
    })
    .from(t3Watches)
    .innerJoin(catalogConnections, eq(catalogConnections.id, t3Watches.connectionId))
    // Only a watch with a Whombat thread shows on a row.
    .where(
      and(isNull(t3Watches.repo), isNotNull(t3Watches.threadRootId), eq(catalogConnections.status, 'active')),
    )
    .orderBy(desc(t3Watches.armedAt))
    .limit(FILL_PER_PASS);
  for (const row of rows) {
    const connection = row.connection as CatalogConnectionRow;
    let projectId: string | null;
    try {
      projectId = projectIdOf(
        await callT3(services, connection, 't3_thread_read', {
          threadId: row.threadId,
          limit: 1,
          maxCharsPerItem: 1,
        }),
      );
    } catch (err) {
      if (!(err instanceof T3Failure && err.code === 'thread_not_found')) return;
      projectId = null;
    }
    const repo = projectId ? await repoOfProject(services, connection, projectId) : '';
    await dbWrite(db, (w) =>
      w
        .update(t3Watches)
        .set({ repo })
        .where(
          and(
            eq(t3Watches.connectionId, row.connectionId),
            eq(t3Watches.threadId, row.threadId),
            isNull(t3Watches.repo),
          ),
        ),
    );
  }
}
