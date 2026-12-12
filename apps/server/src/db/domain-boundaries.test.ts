import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

interface OwnedTable {
  owner: string;
  symbol: string;
  sql: string;
}

/**
 * Software work, monitoring, and host integration tables owned by their respective server modules.
 * Outside modules must call published domain operations instead of importing Drizzle tables or querying
 * their SQL tables directly.
 */
const OWNED_TABLES: readonly OwnedTable[] = [
  // Software work
  { owner: 'projects', symbol: 'projects', sql: 'projects' },
  { owner: 'projects', symbol: 'projectLaunches', sql: 'project_launches' },
  { owner: 'projects', symbol: 'projectShots', sql: 'project_shots' },
  { owner: 't3code', symbol: 't3Watches', sql: 't3_watches' },
  { owner: 't3code', symbol: 't3Launches', sql: 't3_launches' },
  { owner: 'council', symbol: 'councils', sql: 'councils' },
  { owner: 'council', symbol: 'councilMembers', sql: 'council_members' },
  { owner: 'council', symbol: 'councilShots', sql: 'council_shots' },
  { owner: 'council', symbol: 'councilSetups', sql: 'council_setups' },
  { owner: 'delegate', symbol: 'delegations', sql: 'delegations' },
  { owner: 'delegate', symbol: 'delegationTasks', sql: 'delegation_tasks' },
  { owner: 'delegate', symbol: 'delegationShots', sql: 'delegation_shots' },
  { owner: 'prompts', symbol: 'prompts', sql: 'prompts' },
  { owner: 'prompts', symbol: 'promptParts', sql: 'prompt_parts' },
  { owner: 'trackers', symbol: 'trackerCursors', sql: 'tracker_cursors' },
  { owner: 'trackers', symbol: 'trackerItems', sql: 'tracker_items' },
  { owner: 'trackers', symbol: 'trackerGrants', sql: 'tracker_grants' },
  { owner: 'trackers', symbol: 'trackerUpdates', sql: 'tracker_updates' },
  { owner: 'trackers', symbol: 'trackerFixes', sql: 'tracker_fixes' },
  { owner: 'trackers', symbol: 'trackerReplies', sql: 'tracker_replies' },
  { owner: 'trackers', symbol: 'featureRequests', sql: 'feature_requests' },
  { owner: 'deployments', symbol: 'deployments', sql: 'deployments' },

  // Monitoring
  { owner: 'incidents', symbol: 'incidents', sql: 'incidents' },
  { owner: 'incidents', symbol: 'incidentTriggers', sql: 'incident_triggers' },
  { owner: 'incidents', symbol: 'thingWatches', sql: 'thing_watches' },
  { owner: 'things', symbol: 'noticeQuiets', sql: 'notice_quiets' },
  { owner: 'things', symbol: 'watchOffs', sql: 'watch_offs' },
  { owner: 'things', symbol: 'watchOns', sql: 'watch_ons' },
  { owner: 'things', symbol: 'noticeStates', sql: 'notice_states' },
  { owner: 'things', symbol: 'quietWindows', sql: 'quiet_windows' },
  { owner: 'things', symbol: 'quietMaintenanceLeft', sql: 'quiet_maintenance_left' },
  { owner: 'things', symbol: 'thingCauses', sql: 'thing_causes' },
  { owner: 'looks', symbol: 'lookResearches', sql: 'look_researches' },
  { owner: 'looks-ahead', symbol: 'looksAheadSettings', sql: 'looks_ahead_settings' },
  { owner: 'looks-ahead', symbol: 'aheadMatters', sql: 'ahead_matters' },
  { owner: 'looks-ahead', symbol: 'aheadChecks', sql: 'ahead_checks' },
  { owner: 'changes', symbol: 'thingChanges', sql: 'thing_changes' },
  { owner: 'changes', symbol: 'changeBaselines', sql: 'change_baselines' },
  { owner: 'changes', symbol: 'settingsCopies', sql: 'settings_copies' },
  { owner: 'changes', symbol: 'settingsCopyStates', sql: 'settings_copy_states' },
  { owner: 'works', symbol: 'serviceTestRuns', sql: 'service_test_runs' },
  { owner: 'managed', symbol: 'wayOutOutages', sql: 'way_out_outages' },

  // Host integration
  { owner: 'hosts', symbol: 'serverAsks', sql: 'server_asks' },
  { owner: 'hosts', symbol: 'serverNames', sql: 'server_names' },
  { owner: 'hosts', symbol: 'findMyPlaces', sql: 'findmy_places' },
  { owner: 'hosts', symbol: 'findMyStops', sql: 'findmy_stops' },
  { owner: 'hosts', symbol: 'findMyTimelinePeople', sql: 'findmy_timeline_people' },
  { owner: 'hosts', symbol: 'findMyWatches', sql: 'findmy_watches' },
  { owner: 'hosts', symbol: 'followedTasks', sql: 'followed_tasks' },
  { owner: 'care', symbol: 'serverCares', sql: 'server_cares' },
  { owner: 'backup-trust', symbol: 'restoreTestServers', sql: 'restore_test_servers' },
  { owner: 'backup-trust', symbol: 'restoreTests', sql: 'restore_tests' },
  { owner: 'backup-places', symbol: 'backupPlaces', sql: 'backup_places' },
  { owner: 'backup-places', symbol: 'boxBackup', sql: 'box_backup' },
];

/**
 * Host integration modules must also go through owning module operations rather than reading
 * connections, vault, or automations tables directly.
 */
const HOST_INTEGRATION_PREFIXES = ['hosts/', 'care/', 'backup-trust/', 'backup-places/'] as const;
const HOST_EXTERNAL_TABLES: readonly OwnedTable[] = [
  { owner: 'connections', symbol: 'catalogConnections', sql: 'catalog_connections' },
  { owner: 'connections', symbol: 'connectionTools', sql: 'connection_tools' },
  { owner: 'vault', symbol: 'vaultEntries', sql: 'vault_entries' },
  { owner: 'vault', symbol: 'vaultSshServers', sql: 'vault_ssh_servers' },
  { owner: 'automations', symbol: 'automations', sql: 'automations' },
  { owner: 'automations', symbol: 'automationVersions', sql: 'automation_versions' },
];

const SCHEMA_IMPORT_RE =
  /\bimport\s+(?!type\b)([^;]*?)\s+from\s+['"](?:[^'"]*\/)?db\/schema(?:\/[^'"]*)?['"]/g;

const FROM_LIST_RE =
  /\bfrom\s+(?:(?:only\s+)?["\w.]+(?:\s+(?:as\s+)?["\w]+)?\s*,\s*)*(?:only\s+)?["\w.]+(?:\s+(?:as\s+)?["\w]+)?\s*$/i;

/** Removes JS/TS line and block comments while keeping line numbers and string/template contents intact. */
function stripComments(source: string): string {
  const parts: string[] = [];
  let start = 0;
  let i = 0;
  let quote: string | null = null;
  while (i < source.length) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';
    if (quote) {
      if (ch === '\\' && i + 1 < source.length) {
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      if (i > start) parts.push(source.slice(start, i));
      const end = source.indexOf('\n', i + 2);
      i = end === -1 ? source.length : end;
      start = i;
      continue;
    }
    if (ch === '/' && next === '*') {
      if (i > start) parts.push(source.slice(start, i));
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      parts.push(source.slice(i, stop).replace(/[^\n]/g, ' '));
      i = stop;
      start = i;
      continue;
    }
    i += 1;
  }
  if (start < source.length) parts.push(source.slice(start));
  return parts.join('');
}

function makeSqlRegex(tables: readonly OwnedTable[]): RegExp {
  const names = [...new Set(tables.map((t) => t.sql))].join('|');
  return new RegExp(
    `(?:\\b(?:from|join|update|into|truncate(?:\\s+table)?|alter\\s+table|drop\\s+table|copy)\\s+|,\\s*)(?:only\\s+)?(?:"?public"?\\s*\\.\\s*)?"?(${names})\\b`,
    'gi',
  );
}

const OWNED_BY_SYMBOL = new Map(OWNED_TABLES.map((t) => [t.symbol, t]));
const OWNED_BY_SQL = new Map(OWNED_TABLES.map((t) => [t.sql, t]));
const OWNED_SQL_RE = makeSqlRegex(OWNED_TABLES);

const HOST_EXT_BY_SYMBOL = new Map(HOST_EXTERNAL_TABLES.map((t) => [t.symbol, t]));
const HOST_EXT_BY_SQL = new Map(HOST_EXTERNAL_TABLES.map((t) => [t.sql, t]));
const HOST_EXT_SQL_RE = makeSqlRegex(HOST_EXTERNAL_TABLES);

function lineOf(text: string, index: number): number {
  return text.slice(0, index).split('\n').length;
}

function scanRuleSet(
  file: string,
  text: string,
  bySymbol: ReadonlyMap<string, OwnedTable>,
  bySql: ReadonlyMap<string, OwnedTable>,
  sqlRe: RegExp,
): string[] {
  const clean = stripComments(text);
  const violations: string[] = [];

  // 1. Drizzle schema imports (named or namespace).
  if (clean.includes('db/schema')) {
    for (const match of clean.matchAll(SCHEMA_IMPORT_RE)) {
      const clause = match[1] ?? '';
      const baseLine = lineOf(clean, match.index ?? 0);

      const ns = clause.match(/\*\s+as\s+(\w+)/);
      if (ns?.[1]) {
        const prefix = ns[1];
        for (const [symbol, entry] of bySymbol) {
          if (file.startsWith(`${entry.owner}/`)) continue;
          const accessRe = new RegExp(`\\b${prefix}\\.${symbol}\\b`, 'g');
          for (const use of clean.matchAll(accessRe)) {
            violations.push(
              `${file}:${lineOf(clean, use.index ?? 0)} imports ${entry.symbol} via ${prefix}.${symbol}; call an operation in ${entry.owner}/`,
            );
          }
        }
      }

      const brace = clause.match(/\{([\s\S]*?)\}/);
      if (brace?.[1]) {
        for (const rawSpec of brace[1].split(',')) {
          const spec = rawSpec.trim();
          if (!spec || /^type\b/.test(spec)) continue;
          const imported = spec.split(/\s+as\s+/)[0]?.trim();
          if (!imported) continue;
          const entry = bySymbol.get(imported);
          if (!entry || file.startsWith(`${entry.owner}/`)) continue;
          violations.push(
            `${file}:${baseLine} imports ${entry.symbol} from db/schema; call an operation in ${entry.owner}/`,
          );
        }
      }
    }
  }

  // 2. Raw SQL table references.
  for (const match of clean.matchAll(sqlRe)) {
    const table = match[1]?.toLowerCase();
    if (!table) continue;
    const entry = bySql.get(table);
    if (!entry || file.startsWith(`${entry.owner}/`)) continue;
    const idx = match.index ?? 0;
    if (match[0].startsWith(',') && !FROM_LIST_RE.test(clean.slice(Math.max(0, idx - 500), idx))) continue;
    violations.push(
      `${file}:${lineOf(clean, idx)} queries ${table} in SQL; call an operation in ${entry.owner}/`,
    );
  }

  return violations;
}

export function domainBoundaryViolations(file: string, text: string): string[] {
  const found = scanRuleSet(file, text, OWNED_BY_SYMBOL, OWNED_BY_SQL, OWNED_SQL_RE);
  if (HOST_INTEGRATION_PREFIXES.some((prefix) => file.startsWith(prefix))) {
    found.push(...scanRuleSet(file, text, HOST_EXT_BY_SYMBOL, HOST_EXT_BY_SQL, HOST_EXT_SQL_RE));
  }
  return found;
}

describe('domain table ownership boundaries', () => {
  it('enforces software work, monitoring, and host integration table boundaries across server production code', () => {
    const root = join(import.meta.dirname, '..');
    const violations = readdirSync(root, { recursive: true, encoding: 'utf8' }).flatMap((entry) => {
      const path = entry.replaceAll('\\', '/');
      if (!/\.tsx?$/.test(path) || /\.test\.tsx?$|^(?:db|test)\/|(?:^|\/)testing(?:[./-])/.test(path)) {
        return [];
      }
      return domainBoundaryViolations(path, readFileSync(join(root, entry), 'utf8'));
    });
    expect(violations).toEqual([]);
  });

  it('catches foreign Drizzle imports and raw SQL references while allowing owning modules and type-only imports', () => {
    // Foreign Drizzle imports (named, aliased, namespace)
    expect(
      domainBoundaryViolations('chats/work.ts', "import { projects } from '../db/schema/index';"),
    ).toHaveLength(1);
    expect(
      domainBoundaryViolations(
        'home/overview.ts',
        "import { t3Watches as watches } from '../db/schema/t3code';",
      ),
    ).toHaveLength(1);
    expect(
      domainBoundaryViolations(
        'files/service.ts',
        "import * as schema from '../db/schema/index';\nconst q = schema.councilShots;",
      ),
    ).toHaveLength(1);
    expect(
      domainBoundaryViolations('care/facts.ts', "import { restoreTestServers } from '../db/schema/index';"),
    ).toHaveLength(1);
    expect(
      domainBoundaryViolations(
        'backups/restore/servers.ts',
        "import { serverAsks } from '../db/schema/index';",
      ),
    ).toHaveLength(1);
    expect(
      domainBoundaryViolations('hosts/repoint.ts', "import { vaultEntries } from '../db/schema/index';"),
    ).toHaveLength(1);
    expect(
      domainBoundaryViolations(
        'hosts/provision.ts',
        "import { catalogConnections } from '../db/schema/index';",
      ),
    ).toHaveLength(1);

    // Foreign raw SQL queries
    for (const sql of [
      'select * from projects',
      'select * from "public"."t3_watches"',
      'select * from messages join public.council_shots on true',
      'update\n  server_asks set asks_first = $1',
      'insert into restore_test_servers values (1)',
      'delete from ONLY public.look_researches',
      'select * from burrows b, "public"."incident_triggers" t',
      'select * from burrows, thing_causes',
    ]) {
      expect(domainBoundaryViolations('home/overview.ts', `const q = \`${sql}\`;`)).toHaveLength(1);
    }

    // Allowed: owning module, type-only imports, comments, non-table SQL column lists
    expect(
      domainBoundaryViolations(
        'projects/reads.ts',
        "import { projects } from '../db/schema/index';\n`select * from projects`",
      ),
    ).toEqual([]);
    expect(
      domainBoundaryViolations('hosts/asks-store.ts', "import { serverAsks } from '../db/schema/index';"),
    ).toEqual([]);
    expect(
      domainBoundaryViolations(
        'care/facts.ts',
        "import { ok } from './other';\nimport type { LookPlanStepRow, projects } from '../db/schema/index';",
      ),
    ).toEqual([]);
    expect(
      domainBoundaryViolations('home/overview.ts', "import { type projects } from '../db/schema/index';"),
    ).toEqual([]);
    expect(
      domainBoundaryViolations('home/overview.ts', '// notes: reads from projects via projects/reads.ts'),
    ).toEqual([]);
    expect(
      domainBoundaryViolations(
        'home/overview.ts',
        'const q = `select id, projects, incidents from burrows`;',
      ),
    ).toEqual([]);
  });
});
