/**
 * Resets workspace files, agent memory, browser state and burrow settings between yardstick runs,
 * then applies a task's setup fixtures so every repetition and both engines start from the same state.
 */
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { ApplianceSession } from '@whombat/client/session';
import { api, HERMES_MEMORY_DELIMITER, normalizeMemoryFile } from '@whombat/core';
import { agentDefaultGrants, type KeyId } from '@whombat/core/keys';
import type { Sql } from 'postgres';
import type { TaskSetup } from './schema.js';

export interface ResetPaths {
  /** Agent command home (`$WHOMBAT_AGENT_HOME`, default `$WHOMBAT_HOME/agent/home`). */
  agentHome: string;
  /** Hermes/Digger profile root (`$WHOMBAT_HERMES_ROOT`, default `$WHOMBAT_HOME/hermes`). */
  hermesRoot: string;
  /** Optional runner temp/browser directory to clear stale Chromium profiles between runs. */
  browserStateDir?: string | null;
}

export interface ResetEnvironmentOptions {
  paths: ResetPaths;
  burrowId: string;
  burrowSlug: string;
  agentId: string;
  session?: ApplianceSession | null;
  sql?: Sql | null;
}

function safeJoinInside(root: string, rel: string): string {
  const absRoot = resolve(root);
  const absTarget = resolve(absRoot, rel);
  if (absTarget !== absRoot && !absTarget.startsWith(`${absRoot}/`)) {
    throw new Error(`Refusing to touch path outside ${absRoot}: ${rel}`);
  }
  return absTarget;
}

function formatMemoryEntries(entries: readonly string[]): string {
  if (entries.length === 0) return '';
  return normalizeMemoryFile(entries.join(HERMES_MEMORY_DELIMITER));
}

/** Clears the yardstick scratch folder inside `$WHOMBAT_AGENT_HOME`. */
export async function resetWorkspaceFiles(agentHome: string): Promise<void> {
  const yardstickDir = safeJoinInside(agentHome, 'yardstick');
  await rm(yardstickDir, { recursive: true, force: true });
  await mkdir(yardstickDir, { recursive: true });
}

/**
 * Resets `memories/MEMORY.md` and `memories/USER.md` to the entries required by `memory`
 * (or empties both when omitted). Never touches `auth.json` or other profile credentials.
 */
export async function resetMemoryFiles(
  hermesRoot: string,
  memory?: { memory: readonly string[]; user: readonly string[] },
  session?: ApplianceSession | null,
  burrowSlug?: string,
): Promise<void> {
  // Prefer the server's memory.clear when connected so a warm pod quiesces cleanly.
  if (session && burrowSlug) {
    try {
      await session.call(api.memory.clear, { params: { burrow: burrowSlug }, query: {}, body: undefined });
    } catch {
      // Fall back to direct file reset below.
    }
  }

  const memDir = join(hermesRoot, 'memories');
  await mkdir(memDir, { recursive: true, mode: 0o700 });
  const memoryText = formatMemoryEntries(memory?.memory ?? []);
  const userText = formatMemoryEntries(memory?.user ?? []);
  const memoryPath = join(memDir, 'MEMORY.md');
  const userPath = join(memDir, 'USER.md');

  if (memoryText) await writeFile(memoryPath, memoryText, { encoding: 'utf8', mode: 0o600 });
  else await rm(memoryPath, { force: true });

  if (userText) await writeFile(userPath, userText, { encoding: 'utf8', mode: 0o600 });
  else await rm(userPath, { force: true });
}

/** Reads `MEMORY.md` and `USER.md` after a run for state verification. */
export async function readMemorySnapshot(
  hermesRoot: string,
): Promise<{ memoryText: string; userText: string }> {
  const readOpt = async (name: string) => {
    try {
      return await readFile(join(hermesRoot, 'memories', name), 'utf8');
    } catch {
      return '';
    }
  };
  return {
    memoryText: await readOpt('MEMORY.md'),
    userText: await readOpt('USER.md'),
  };
}

/** Clears kept browser sites in Whombat and removes stale Chromium profile directories if configured. */
export async function resetBrowserState(options: {
  session?: ApplianceSession | null;
  sql?: Sql | null;
  burrowId: string;
  burrowSlug: string;
  browserStateDir?: string | null;
}): Promise<void> {
  if (options.session) {
    try {
      const res = await options.session.call(api.keptSites.list, {
        params: { burrow: options.burrowSlug },
        query: {},
        body: undefined,
      });
      if (res.status >= 200 && res.status < 300) {
        const sites = (res.body as { sites?: { id: string }[] })?.sites ?? [];
        for (const site of sites) {
          await options.session.call(api.keptSites.stop, {
            params: { burrow: options.burrowSlug, siteId: site.id },
            query: {},
            body: undefined,
          });
        }
      }
    } catch {
      // Fall through to Postgres cleanup below.
    }
  }

  if (options.sql) {
    await options.sql`delete from kept_sites where burrow_id = ${options.burrowId}`;
  }

  if (options.browserStateDir) {
    try {
      const entries = await readdir(options.browserStateDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith('chromium-') || entry.name.startsWith('browser-')) {
          await rm(join(options.browserStateDir, entry.name), { recursive: true, force: true });
        }
      }
    } catch {
      // Directory may not exist yet before the browser has ever started.
    }
  }
}

/** Applies default seed burrow settings and grants, then layers any task-specific overrides. */
export async function resetSeedBurrowState(
  options: ResetEnvironmentOptions,
  setup: TaskSetup,
): Promise<void> {
  const { session, sql, burrowId, burrowSlug, agentId } = options;

  // Restore seeded Burrow HQ defaults (Europe/Amsterdam, linkPreviews null).
  if (session) {
    try {
      await session.call(api.burrows.update, {
        params: { burrow: burrowSlug },
        query: {},
        body: { timeZone: 'Europe/Amsterdam' },
      });
    } catch {
      // Fall back to Postgres reset below.
    }
  }
  if (sql) {
    await sql`
      update burrows
      set time_zone = 'Europe/Amsterdam',
          link_previews = null
      where id = ${burrowId}
    `;
    // Remove PR reviewer rows Dusty added in earlier runs (keep Mara's seeded review on PR #482).
    await sql`
      delete from pr_reviewers
      where pr_id = 'pr_482' and principal_id = ${agentId}
    `;
    await sql`
      update pull_requests
      set state = 'open', merged_at = null, merged_by_id = null
      where id = 'pr_482' and burrow_id = ${burrowId}
    `;
    // Remove canvases created by yardstick runs (preserve the four seeded Burrow HQ canvases).
    await sql`
      delete from canvases
      where burrow_id = ${burrowId}
        and id not in (
          'cvs_invoice-pdf-plan',
          'cvs_invoicing-rules-v3',
          'cvs_service-map',
          'cvs_onboarding-revamp-plan'
        )
    `;
    // Remove approvals created by yardstick runs (preserve seeded apr_staging-482).
    await sql`
      delete from approvals
      where burrow_id = ${burrowId}
        and id <> 'apr_staging-482'
    `;
  }

  // Restore Dusty's default grants plus any task-specific overrides.
  const defaults = agentDefaultGrants(agentId).map(({ keyId, tier, scope }) => ({
    keyId,
    tier,
    ...(scope ? { scope } : {}),
  }));
  const byKey = new Map(defaults.map((g) => [g.keyId, g]));
  for (const override of setup.grants) {
    byKey.set(override.keyId as KeyId, { keyId: override.keyId as KeyId, tier: override.tier });
  }
  const nextGrants = [...byKey.values()];

  if (session) {
    await session.call(api.agent.setKeys, {
      params: { burrow: burrowSlug },
      query: {},
      body: { grants: nextGrants },
    });
  } else if (sql) {
    await sql.begin(async (tx) => {
      await tx`delete from grants where burrow_id = ${burrowId} and agent_id = ${agentId}`;
      for (const [position, g] of nextGrants.entries()) {
        const scopeVal = g.scope ? JSON.stringify(g.scope) : null;
        await tx`
          insert into grants (burrow_id, agent_id, key_id, tier, scope, position)
          values (${burrowId}, ${agentId}, ${g.keyId}, ${g.tier}, ${scopeVal}::jsonb, ${position})
        `;
      }
    });
  }
}

/** Writes task fixture files into `$WHOMBAT_AGENT_HOME`. */
export async function seedTaskFiles(agentHome: string, setup: TaskSetup): Promise<void> {
  for (const file of setup.files) {
    const absPath = safeJoinInside(agentHome, file.path);
    await mkdir(dirname(absPath), { recursive: true });
    await writeFile(absPath, file.content, 'utf8');
    if (file.executable) await chmod(absPath, 0o755);
  }
}

/** Full clean reset and task setup run before each yardstick repetition. */
export async function prepareTaskEnvironment(
  options: ResetEnvironmentOptions,
  setup: TaskSetup,
): Promise<void> {
  await resetWorkspaceFiles(options.paths.agentHome);
  await resetMemoryFiles(options.paths.hermesRoot, setup.memory, options.session, options.burrowSlug);
  await resetBrowserState({
    session: options.session,
    sql: options.sql,
    burrowId: options.burrowId,
    burrowSlug: options.burrowSlug,
    browserStateDir: options.paths.browserStateDir,
  });
  await resetSeedBurrowState(options, setup);
  await seedTaskFiles(options.paths.agentHome, setup);
}
