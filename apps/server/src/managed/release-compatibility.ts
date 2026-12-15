/**
 * The manager tells the server which release it would return to after a failed update. Each managed release
 * records its own schema at first start so modules can check what that release can read.
 */
import type { UpdateFacts } from '@whombat/control-contracts/local';
import { eq } from 'drizzle-orm';
import type { Config } from '../config';
import type { Database } from '../db/client';
import { runtimeReleases } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { buildInfo } from '../version';

/**
 * The release the box would go back to if this one failed, from the manager's update facts: `none` when it has nothing
 * to go back to (it never updated, or no update helper started this runtime), `unknown` when the facts don't say (none
 * yet, this runtime started before its release was recorded, or this release came back another way than an update,
 * such as a fallback at boot).
 */
export type RollbackTarget = { kind: 'none' } | { kind: 'unknown' } | { kind: 'release'; id: string };

/** `WHOMBAT_RELEASE_ID` of a runtime that started before the update helper recorded the box's release: not a release. */
export const BEFORE_FIRST_RELEASE = 'factory';

export function rollbackTarget(update: UpdateFacts | null | undefined, me: string | null): RollbackTarget {
  // Every runtime the appliance starts names its release (`runtime.nix`). One that names none wasn't started by the
  // update helper, so no manager rolls it back after a failed update: nothing to go back to.
  if (!me) return { kind: 'none' };
  if (!update) return { kind: 'unknown' };
  // Being tried: a failure goes back to the release the box runs as its current one.
  if (update.candidate === me && update.current !== me) return { kind: 'release', id: update.current };
  if (update.current !== me) return { kind: 'unknown' };
  if (!update.lastUpdate) return { kind: 'none' };
  if (update.lastUpdate.release !== me) return { kind: 'unknown' };
  return update.lastUpdate.from ? { kind: 'release', id: update.lastUpdate.from } : { kind: 'none' };
}

/**
 * Records the running release in `runtime_releases` (once, at its first start, with the commit it was built from), on a
 * managed box that names it. A runtime that started before the box's release was recorded names none yet: it is
 * restarted once it is (`provisioning.nix`), and records itself then.
 */
export async function recordRuntimeRelease(
  db: Database,
  config: Pick<Config, 'WHOMBAT_RELEASE_ID'>,
  now: Date,
): Promise<void> {
  const releaseId = config.WHOMBAT_RELEASE_ID?.trim();
  if (!releaseId || releaseId === BEFORE_FIRST_RELEASE) return;
  const build = buildInfo();
  await dbWrite(db, (w) =>
    w
      .insert(runtimeReleases)
      .values({
        releaseId,
        version: build.version,
        schema: build.schema,
        firstStartedAt: now,
        runs: build.gitSha ? { commit: build.gitSha } : null,
      })
      .onConflictDoNothing(),
  );
}

/** Whether `releaseId` recorded itself in `runtime_releases`. */
export async function knownRelease(db: Database, releaseId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: runtimeReleases.releaseId })
    .from(runtimeReleases)
    .where(eq(runtimeReleases.releaseId, releaseId));
  return !!row;
}

/** The newest migration `releaseId` had when it recorded itself, or null (not recorded, or it didn't say). */
export async function releaseSchema(db: Database, releaseId: string): Promise<string | null> {
  const [row] = await db
    .select({ schema: runtimeReleases.schema })
    .from(runtimeReleases)
    .where(eq(runtimeReleases.releaseId, releaseId));
  return row?.schema ?? null;
}

type ReleaseConfig = Pick<Config, 'NODE_ENV' | 'WHOMBAT_RELEASE_ID'>;
type SchemaMarker = string | (() => string | null);

export class ReleaseCompatibility {
  #facts: (() => UpdateFacts | null) | null = null;
  readonly #recorded = new Set<string>();
  readonly #supported = new Map<SchemaMarker, Set<string>>();

  constructor(
    private readonly config: ReleaseConfig,
    private readonly known: (releaseId: string) => Promise<boolean>,
    private readonly schemaOf: (releaseId: string) => Promise<string | null> = async () => null,
  ) {}

  static forDatabase(db: Database, config: ReleaseConfig): ReleaseCompatibility {
    return new ReleaseCompatibility(
      config,
      (id) => knownRelease(db, id),
      (id) => releaseSchema(db, id),
    );
  }

  /** Read the manager's latest facts on every check, including after a rollback. */
  follow(facts: () => UpdateFacts | null): void {
    this.#facts = facts;
  }

  /** The earliest features only need a release record, even if it has no schema. */
  recorded(): Promise<boolean> {
    return this.#ready(this.#recorded, this.known);
  }

  /** Migration tags sort in order. Resolve a named migration only when we need to check a release. */
  schemaReady(marker: SchemaMarker): Promise<boolean> {
    let found = this.#supported.get(marker);
    if (!found) {
      found = new Set<string>();
      this.#supported.set(marker, found);
    }
    return this.#ready(found, async (id) => {
      const schema = await this.schemaOf(id);
      const first = typeof marker === 'string' ? marker : marker();
      return schema !== null && first !== null && schema >= first;
    });
  }

  /** A recorded release stays recorded. Retry misses because the record may still arrive. */
  async #ready(found: Set<string>, supports: (id: string) => Promise<boolean>): Promise<boolean> {
    if (this.config.NODE_ENV !== 'production') return true;
    const target = rollbackTarget(this.#facts?.() ?? null, this.config.WHOMBAT_RELEASE_ID?.trim() || null);
    if (target.kind !== 'release') return target.kind === 'none';
    if (found.has(target.id)) return true;
    if (!(await supports(target.id))) return false;
    found.add(target.id);
    return true;
  }
}
