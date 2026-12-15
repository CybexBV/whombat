/**
 * The burrow's code projects (docs/decisions/projects-place.md): one per T3 Code project of each T3 Code connection,
 * filled from T3 Code's own project list (the list the prompt picker reads, kept a minute) at most every few minutes
 * when the Projects place is read. A project T3 Code no longer lists is hidden and its row kept, so its records and
 * numbers stay. Its repository is the one T3 Code finds for the checkout; GitHub's id for it comes from what Whombat
 * knows (its repositories, else one GitHub read), so a renamed repository stays the same and shows its new name.
 */
import { type CodeT3State, newId } from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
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
/** Uncached GitHub repository lookups run at most this many at once. */
const GITHUB_LOOKUPS_AT_ONCE = 4;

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
 * With `background` (when rows are already cached in Postgres), a stale refresh runs in the background and the last
 * known state is returned immediately.
 */
export async function refreshInventory(
  services: Services,
  burrowId: string,
  opts: { force?: boolean; background?: boolean } = {},
): Promise<CodeT3State> {
  const all = refreshes.get(services) ?? new Map<string, Refresh>();
  refreshes.set(services, all);
  const kept = all.get(burrowId);
  const now = Date.now();
  if (kept && !opts.force && now - kept.at < INVENTORY_EVERY_MS) return kept.state;
  if (kept?.pending) return opts.background ? kept.state : kept.pending;
  const entry: Refresh = { at: kept?.at ?? 0, state: kept?.state ?? 'ready', pending: null };
  const pending = readInventory(services, burrowId).then(
    (state) => {
      if (all.get(burrowId) === entry && entry.pending === pending) {
        entry.at = Date.now();
        entry.state = state;
        entry.pending = null;
      }
      return state;
    },
    (err: unknown) => {
      if (all.get(burrowId) === entry && entry.pending === pending) {
        entry.pending = null;
      }
      throw err;
    },
  );
  entry.pending = pending;
  all.set(burrowId, entry);
  if (opts.background) {
    pending.catch(() => undefined);
    return kept?.state ?? 'ready';
  }
  return pending;
}

/** Forget when each burrow was last read (tests). */
export function forgetInventory(services: Services): void {
  refreshes.delete(services);
  unnamed.delete(services);
}

async function readInventory(services: Services, burrowId: string): Promise<CodeT3State> {
  const connections = await t3ConnectionsOf(services.db, burrowId);
  if (!connections.length) return 'not_connected';
  const results = await Promise.all(
    connections.map(async (connection) => {
      let found: T3ProjectFound[];
      try {
        found = await knownProjects(services, connection);
      } catch (err) {
        services.log.info(
          { err: err instanceof Error ? err.name : 'error', connectionId: connection.id },
          'code projects: T3 Code’s projects could not be read',
        );
        return false;
      }
      await keepProjects(services, burrowId, connection, found);
      return true;
    }),
  );
  return results.some(Boolean) ? 'ready' : 'unreachable';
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
  const [rows, repoRows] = await Promise.all([
    db.select().from(codeProjects).where(eq(codeProjects.connectionId, connection.id)),
    db
      .select({ fullName: repos.fullName, githubRepoId: repos.githubRepoId })
      .from(repos)
      .where(eq(repos.burrowId, burrowId)),
  ]);
  const idByName = new Map<string, number>();
  const nameById = new Map<number, string>();
  for (const r of repoRows) {
    if (r.githubRepoId === null) continue;
    idByName.set(r.fullName.toLowerCase(), r.githubRepoId);
    nameById.set(r.githubRepoId, r.fullName);
  }
  const byT3 = new Map(rows.map((r) => [r.t3ProjectId, r]));
  const parsed = found.map((p) => {
    const facts = projectFacts(p);
    const row = byT3.get(p.id);
    const repoChanged = (row?.repo ?? null)?.toLowerCase() !== facts.repo?.toLowerCase();
    return { p, facts, row, repoChanged };
  });
  const missingNames = [
    ...new Map(
      parsed.flatMap(({ facts, row, repoChanged }) => {
        if (!facts.repo || !(repoChanged || row?.githubRepoId == null)) return [];
        const key = facts.repo.toLowerCase();
        return idByName.has(key) ? [] : [[key, facts.repo] as const];
      }),
    ).values(),
  ];
  if (missingNames.length) {
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(GITHUB_LOOKUPS_AT_ONCE, missingNames.length) }, async () => {
        while (next < missingNames.length) {
          const repoName = missingNames[next++] as string;
          const id = await fetchGithubId(services, burrowId, repoName);
          if (id !== null) idByName.set(repoName.toLowerCase(), id);
        }
      }),
    );
  }
  const touchIds: string[] = [];
  for (const { p, facts, row, repoChanged } of parsed) {
    const githubRepoId =
      facts.repo && (repoChanged || row?.githubRepoId == null)
        ? (idByName.get(facts.repo.toLowerCase()) ?? null)
        : facts.repo
          ? (row?.githubRepoId ?? null)
          : null;
    // A repository renamed on GitHub keeps its id: its name follows the one Whombat knows now.
    const repo = (githubRepoId !== null ? nameById.get(githubRepoId) : undefined) ?? facts.repo;
    const unchanged =
      row &&
      row.hiddenAt === null &&
      row.name === facts.name &&
      row.folder === facts.folder &&
      row.repo === repo &&
      row.githubRepoId === githubRepoId;
    if (unchanged) {
      if (now.getTime() - row.lastSeenAt.getTime() >= INVENTORY_EVERY_MS) touchIds.push(row.id);
      continue;
    }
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
  if (touchIds.length) {
    await dbWrite(db, (w) =>
      w.update(codeProjects).set({ lastSeenAt: now }).where(inArray(codeProjects.id, touchIds)),
    );
  }
  const listed = new Set(found.map((p) => p.id));
  const goneIds = rows.filter((r) => r.hiddenAt === null && !listed.has(r.t3ProjectId)).map((r) => r.id);
  if (goneIds.length) {
    await dbWrite(db, (w) =>
      w
        .update(codeProjects)
        .set({ hiddenAt: now, updatedAt: now })
        .where(and(inArray(codeProjects.id, goneIds), isNull(codeProjects.hiddenAt))),
    );
  }
}

/** GitHub's id of a repository not yet stored in `repos`; null when GitHub isn't connected or can't say. */
async function fetchGithubId(services: Services, burrowId: string, repo: string): Promise<number | null> {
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

/** Visible code projects from a loaded list, sorted by name. Pure. */
export function sortShownCodeProjects(all: readonly CodeProjectRow[]): CodeProjectRow[] {
  return all
    .filter((r) => r.hiddenAt === null)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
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
