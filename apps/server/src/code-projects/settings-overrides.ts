/**
 * Which setup a piece of software work runs on (docs/decisions/projects-place.md): Settings → Software development with
 * the own choices of the code project it works in over them. Read where one setup is picked today: a hand-over, a
 * checklist, a council, a project's milestones. Other modules call these, never the table.
 */
import { createHash } from 'node:crypto';
import {
  canonicalJson,
  hasOverrides,
  ProjectSoftwareOverrides,
  type SoftwareSetupSaved,
  withProjectOverrides,
} from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { codeProjects } from '../db/schema/index';
import type { Services } from '../services';
import { softwareFor } from '../software/choose';
import { loadSoftware } from '../software/setup';
import { codeProjectByT3, codeProjectRow, threadRecordOf } from './store';

/** A code project's own choices as kept, or null: none, or nothing readable. */
export function overridesOfRow(row: { overrides?: unknown }): ProjectSoftwareOverrides | null {
  if (!row.overrides) return null;
  const parsed = ProjectSoftwareOverrides.safeParse(row.overrides);
  return parsed.success && hasOverrides(parsed.data) ? parsed.data : null;
}

/**
 * A fingerprint of a code project's own settings as kept: a change asked about on a card runs only while it still
 * matches, so a yes never undoes what changed on the page meanwhile.
 */
export function codeProjectSettingsHash(row: { ownThreads: boolean; overrides?: unknown }): string {
  return createHash('sha256')
    .update(canonicalJson({ ownThreads: row.ownThreads, overrides: overridesOfRow(row) }))
    .digest('hex');
}

/**
 * A code project's own settings as they are now, with Settings' setup that whatever it leaves out follows, and their
 * fingerprint: what an assistant's card about a change starts from. Null when the project isn't this burrow's.
 */
export async function codeProjectSettingsNow(db: Db | Tx, burrowId: string, codeProjectId: string) {
  const [row, software] = await Promise.all([
    codeProjectRow(db, burrowId, codeProjectId),
    loadSoftware(db, burrowId),
  ]);
  if (!row || !software) return null;
  return {
    name: row.name,
    ownThreads: row.ownThreads,
    overrides: overridesOfRow(row) ?? { kinds: {}, council: null, finishLine: null },
    setup: software.setup,
    hash: codeProjectSettingsHash(row),
  };
}

/** The own choices of the code projects of these T3 Code projects on one connection, by T3 Code's project id. */
export async function overridesByT3(
  db: Db | Tx,
  connectionId: string | null,
  t3ProjectIds: readonly (string | null | undefined)[],
): Promise<Map<string, ProjectSoftwareOverrides>> {
  const ids = [...new Set(t3ProjectIds.filter((id): id is string => !!id))];
  const out = new Map<string, ProjectSoftwareOverrides>();
  if (!connectionId || !ids.length) return out;
  const rows = await db
    .select({ t3ProjectId: codeProjects.t3ProjectId, overrides: codeProjects.overrides })
    .from(codeProjects)
    .where(and(eq(codeProjects.connectionId, connectionId), inArray(codeProjects.t3ProjectId, ids)));
  for (const row of rows) {
    const o = overridesOfRow(row);
    if (o) out.set(row.t3ProjectId, o);
  }
  return out;
}

/** Where a piece of work runs: its T3 Code project, or a thread whose project Whombat recorded. */
export interface SoftwarePlace {
  connectionId: string;
  t3ProjectId?: string | null;
  threadId?: string | null;
}

export interface PlaceSoftware {
  /** Settings with the code project's choices over them (its finish line on its repository, when it has one). */
  setup: SoftwareSetupSaved;
  /** The code project's own choices; null: none, so everything is Settings'. */
  overrides: ProjectSoftwareOverrides | null;
  /** The code project's name, for lines that say whose choice it is. */
  projectName: string | null;
}

/** The code project of a place, or null when Whombat knows none. */
async function codeProjectOfPlace(db: Db, burrowId: string, place: SoftwarePlace) {
  if (place.t3ProjectId) return codeProjectByT3(db, place.connectionId, place.t3ProjectId);
  if (!place.threadId) return null;
  const thread = await threadRecordOf(db, place.connectionId, place.threadId);
  if (!thread || thread.burrowId !== burrowId) return null;
  if (thread.codeProjectId) return codeProjectRow(db, burrowId, thread.codeProjectId);
  return thread.t3ProjectId ? codeProjectByT3(db, place.connectionId, thread.t3ProjectId) : null;
}

/**
 * Settings → Software development for work in a place, with its code project's own choices over them; null while
 * software development is off (every job then runs as before it, the project's choices too).
 */
export async function softwareForPlace(
  services: Services,
  burrowId: string,
  place: SoftwarePlace | null,
): Promise<PlaceSoftware | null> {
  const setup = await softwareFor(services, burrowId);
  if (!setup) return null;
  const row = place ? await codeProjectOfPlace(services.db, burrowId, place) : null;
  const overrides = row && row.burrowId === burrowId ? overridesOfRow(row) : null;
  if (!row || !overrides) return { setup, overrides: null, projectName: null };
  return { setup: withProjectOverrides(setup, overrides, row.repo), overrides, projectName: row.name };
}
