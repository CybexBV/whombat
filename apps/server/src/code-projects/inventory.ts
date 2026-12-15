/**
 * The burrow's code projects (docs/decisions/projects-place.md): one per T3 Code project of each T3 Code connection,
 * filled from T3 Code's own project list (the list the prompt picker reads, kept a minute) at most every few minutes
 * when the Projects place is read. A project T3 Code no longer lists is hidden and its row kept, so its records and
 * numbers stay. Its repository is the one T3 Code finds for the checkout; GitHub's id for it comes from what Whombat
 * knows (its repositories, else one GitHub read), so a renamed repository stays the same and shows its new name.
 */
import { type CodeT3State, newId } from '@whombat/core';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import type { T3ProjectFound } from '../council/run';
import type { Db } from '../db/client';
import { catalogConnections, codeProjects, repos } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { knownProjects } from '../t3code/project-repo';
import type { CodeProjectRow } from './store';

/** The inventory is read again on a read at most this often. */
export const INVENTORY_EVERY_MS = 3 * 60_000;

/** A repository GitHub couldn't name is asked about again after this long. */
const GITHUB_RETRY_MS = 60 * 60_000;

/** The T3 Code connections of the burrow that can be read now. */
export async function t3ConnectionsOf(db: Db, burrowId: string): Promise<CatalogConnectionRow[]> {
  const rows = await db
    .select()
    .from(catalogConnections)
    .where(
      and(
        eq(catalogConnections.burrowId, burrowId),
        eq(catalogConnections.catalogId, 't3code'),
        eq(catalogConnections.status, 'active'),
      ),
    );
  return rows as CatalogConnectionRow[];
}

/** The burrows of this box with a T3 Code connection that can be read now, at most two (the root socket asks). */
export async function t3BurrowIds(db: Db): Promise<string[]> {
  const rows = await db
    .selectDistinct({ burrowId: catalogConnections.burrowId })
    .from(catalogConnections)
    .where(and(eq(catalogConnections.catalogId, 't3code'), eq(catalogConnections.status, 'active')))
    .limit(2);
  return rows.map((r) => r.burrowId);
}

/** What a project row should say now from T3 Code's project. Pure. */
export function projectFacts(p: Pick<T3ProjectFound, 'title' | 'root' | 'repo'>): {
  name: string;
  folder: string | null;
  repo: string | null;
} {
  const last =
    p.root
      .replace(/[\\/]+$/, '')
      .split(/[\\/]/)
      .at(-1) ?? '';
  return {
    name: (p.title.trim() || last || 'A project').slice(0, 120),
    folder: p.root.trim() || null,
    repo: p.repo?.trim() || null,
  };
}

interface Refresh {
  at: number;
  state: CodeT3State;
  pending: Promise<CodeT3State> | null;
}

const refreshes = new WeakMap<Services, Map<string, Refresh>>();
/** Repositories GitHub couldn't name, and when it was last asked. */
const unnamed = new WeakMap<Services, Map<string, number>>();

/**
 * Brings the burrow's code projects up to date with T3 Code, at most every `INVENTORY_EVERY_MS` (`force`: now), and
 * says whether T3 Code could be asked: `not_connected` without a T3 Code connection, `unreachable` when none answered.
 * Reads that come while one runs wait for it.
 */
export async function refreshInventory(
  services: Services,
  burrowId: string,
  opts: { force?: boolean } = {},
): Promise<CodeT3State> {
  const all = refreshes.get(services) ?? new Map<string, Refresh>();
  refreshes.set(services, all);
  const kept = all.get(burrowId);
  const now = Date.now();
  if (kept?.pending) return kept.pending;
  if (kept && !opts.force && now - kept.at < INVENTORY_EVERY_MS) return kept.state;
  const pending = readInventory(services, burrowId).finally(() => {
    const entry = all.get(burrowId);
    if (entry) entry.pending = null;
  });
  all.set(burrowId, { at: now, state: kept?.state ?? 'ready', pending });
  const state = await pending;
  all.set(burrowId, { at: now, state, pending: null });
  return state;
}

/** Forget when each burrow was last read (tests). */
export function forgetInventory(services: Services): void {
  refreshes.delete(services);
  unnamed.delete(services);
}

async function readInventory(services: Services, burrowId: string): Promise<CodeT3State> {
  const connections = await t3ConnectionsOf(services.db, burrowId);
  if (!connections.length) return 'not_connected';
  let answered = 0;
  for (const connection of connections) {
    let found: T3ProjectFound[];
    try {
      found = await knownProjects(services, connection);
    } catch (err) {
      services.log.info(
        { err: err instanceof Error ? err.name : 'error', connectionId: connection.id },
        'code projects: T3 Code’s projects could not be read',
      );
      continue;
    }
    answered++;
    await keepProjects(services, burrowId, connection, found);
  }
  return answered ? 'ready' : 'unreachable';
}

/** Writes one connection's projects as T3 Code lists them now, and hides the ones it no longer lists. */
async function keepProjects(
  services: Services,
  burrowId: string,
  connection: CatalogConnectionRow,
  found: readonly T3ProjectFound[],
): Promise<void> {
  const db = services.db;
  const now = services.clock();
  const rows = await db.select().from(codeProjects).where(eq(codeProjects.connectionId, connection.id));
  const byT3 = new Map(rows.map((r) => [r.t3ProjectId, r]));
  for (const p of found) {
    const facts = projectFacts(p);
    const row = byT3.get(p.id);
    const repoChanged = (row?.repo ?? null)?.toLowerCase() !== facts.repo?.toLowerCase();
    const githubRepoId =
      facts.repo && (repoChanged || row?.githubRepoId == null)
        ? await githubIdOf(services, burrowId, facts.repo)
        : facts.repo
          ? (row?.githubRepoId ?? null)
          : null;
    // A repository renamed on GitHub keeps its id: its name follows the one Whombat knows now.
    const repo = (githubRepoId !== null ? await repoNameOf(db, burrowId, githubRepoId) : null) ?? facts.repo;
    const same =
      row &&
      row.hiddenAt === null &&
      row.name === facts.name &&
      row.folder === facts.folder &&
      row.repo === repo &&
      row.githubRepoId === githubRepoId &&
      now.getTime() - row.lastSeenAt.getTime() < INVENTORY_EVERY_MS;
    if (same) continue;
    await dbWrite(db, (w) =>
      w
        .insert(codeProjects)
        .values({
          id: newId('codeProject'),
          burrowId,
          connectionId: connection.id,
          t3ProjectId: p.id,
          name: facts.name,
          folder: facts.folder,
          repo,
          githubRepoId,
          lastSeenAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: [codeProjects.connectionId, codeProjects.t3ProjectId],
          set: {
            name: facts.name,
            folder: facts.folder,
            repo,
            githubRepoId,
            hiddenAt: null,
            lastSeenAt: now,
            updatedAt: now,
          },
        }),
    );
  }
  const listed = new Set(found.map((p) => p.id));
  const gone = rows.filter((r) => r.hiddenAt === null && !listed.has(r.t3ProjectId));
  for (const r of gone)
    await dbWrite(db, (w) =>
      w
        .update(codeProjects)
        .set({ hiddenAt: now, updatedAt: now })
        .where(and(eq(codeProjects.id, r.id), isNull(codeProjects.hiddenAt))),
    );
}

/** GitHub's id of a repository: from Whombat's own repositories, else one GitHub read; null when neither says. */
async function githubIdOf(services: Services, burrowId: string, repo: string): Promise<number | null> {
  const [known] = await services.db
    .select({ id: repos.githubRepoId })
    .from(repos)
    .where(
      and(
        eq(repos.burrowId, burrowId),
        sql`lower(${repos.fullName}) = lower(${repo})`,
        isNotNull(repos.githubRepoId),
      ),
    )
    .limit(1);
  if (known?.id != null) return known.id;
  const adapter = services.github.adapter;
  if (!adapter) return null;
  const asked = unnamed.get(services) ?? new Map<string, number>();
  unnamed.set(services, asked);
  const key = `${burrowId}\0${repo.toLowerCase()}`;
  const last = asked.get(key);
  if (last !== undefined && Date.now() - last < GITHUB_RETRY_MS) return null;
  try {
    // As the burrow: a managed Whombat reaches GitHub only for the repositories of the burrow that asks.
    return (await githubScope.run({ burrowId }, () => adapter.getRepo(repo))).id;
  } catch {
    asked.set(key, Date.now());
    return null;
  }
}

/** The name Whombat knows a GitHub repository by now (it follows renames), or null. */
async function repoNameOf(db: Db, burrowId: string, githubRepoId: number): Promise<string | null> {
  const [row] = await db
    .select({ fullName: repos.fullName })
    .from(repos)
    .where(and(eq(repos.burrowId, burrowId), eq(repos.githubRepoId, githubRepoId)))
    .limit(1);
  return row?.fullName ?? null;
}

/** The burrow's code projects T3 Code lists now, by name. */
export async function shownCodeProjects(db: Db, burrowId: string): Promise<CodeProjectRow[]> {
  const rows = await db
    .select()
    .from(codeProjects)
    .where(and(eq(codeProjects.burrowId, burrowId), isNull(codeProjects.hiddenAt)));
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The other code projects on the same repository, by name (“also in …”). Pure. */
export function alsoInOf(row: CodeProjectRow, all: readonly CodeProjectRow[]): string[] {
  const same = (o: CodeProjectRow) =>
    o.id !== row.id &&
    o.hiddenAt === null &&
    (row.githubRepoId !== null && o.githubRepoId !== null
      ? o.githubRepoId === row.githubRepoId
      : !!row.repo && !!o.repo && o.repo.toLowerCase() === row.repo.toLowerCase());
  return all
    .filter(same)
    .map((o) => o.name)
    .slice(0, 10);
}
