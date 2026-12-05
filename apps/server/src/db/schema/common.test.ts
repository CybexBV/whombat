/**
 * The leftovers of `appliance_state`, `t3_watches` and `delegations` (docs/decisions/tidy-dead-code.md) are never named in SQL: the
 * runtime reads and returns those rows through their column sets and inserts leave the leftovers out, so a later
 * release can drop them and a box rolled back to this one still works. Whombat House's tables are left the same way:
 * nothing outside the schema names them. Pure: it builds the SQL without a database and reads the sources.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { eq, getTableName, is } from 'drizzle-orm';
import { PgTable } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import { describe, expect, it } from 'vitest';
import * as house from './house';
import * as houseAutomations from './house-automations';
import * as houseHaAutomations from './house-ha-automations';
import * as houseHistory from './house-history';
import * as schema from './index';
import {
  applianceState,
  applianceStateColumns,
  delegationColumns,
  delegations,
  t3WatchColumns,
  t3Watches,
} from './index';

const db = drizzle.mock({ schema });
const SRC = join(__dirname, '..', '..');
const LEFTOVERS =
  /"(licence_token|licence_high_water|licence_clock_mark|house_service_token_enc|branch|project_id)"/;
// `delegations` has a `branch` and a `project_id` of its own.
const DELEGATION_LEFTOVERS = /"delivery"/;

describe('leftover columns', () => {
  it('whole-row reads and returns name only live columns', () => {
    const reads = [
      db.select(applianceStateColumns).from(applianceState).where(eq(applianceState.id, 1)),
      db.select(t3WatchColumns).from(t3Watches),
      db.select({ watch: t3WatchColumns }).from(t3Watches),
      db.update(t3Watches).set({ title: 'x' }).returning(t3WatchColumns),
    ];
    for (const read of reads) {
      const { sql } = read.toSQL();
      expect(sql).toContain('"');
      expect(sql).not.toMatch(LEFTOVERS);
    }
    const delegation = db.select({ d: delegationColumns }).from(delegations).toSQL().sql;
    expect(delegation).toContain('"stage"');
    expect(delegation).not.toMatch(DELEGATION_LEFTOVERS);
    expect(Object.keys(applianceStateColumns)).toContain('claimDeviceId');
    expect(Object.keys(t3WatchColumns)).toContain('progress');
  });

  it('inserts leave the leftovers out', () => {
    const appliance = db.insert(applianceState).values({ id: 1 }).onConflictDoNothing().toSQL().sql;
    expect(appliance).toContain('"claim_device_id"');
    expect(appliance).not.toMatch(LEFTOVERS);
    const watch = db
      .insert(t3Watches)
      .values({
        burrowId: 'b',
        connectionId: 'c',
        threadId: 't',
        title: 'x',
        conversationId: 'v',
        agentId: 'a',
        armedAt: new Date(0),
      })
      .toSQL().sql;
    expect(watch).toContain('"progress"');
    expect(watch).not.toMatch(LEFTOVERS);
    const delegation = db
      .insert(delegations)
      .values({
        id: 'd',
        burrowId: 'b',
        conversationId: 'v',
        agentId: 'a',
        connectionId: 'c',
        title: 'x',
        stage: 'offer',
        atOnce: 1,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      })
      .toSQL().sql;
    expect(delegation).toContain('"stage"');
    expect(delegation).not.toMatch(DELEGATION_LEFTOVERS);
  });

  it('no runtime source reads these tables whole', () => {
    const found: string[] = [];
    const table = '(applianceState|t3Watches|delegations)';
    const checks = [
      new RegExp(
        `\\.select\\(\\s*\\)[^;]*?\\.(from|innerJoin|leftJoin|rightJoin|fullJoin)\\(${table}\\b`,
        'g',
      ),
      new RegExp(`\\.(update|insert|delete)\\(${table}\\)[^;]*?\\.returning\\(\\s*\\)`, 'g'),
      new RegExp(`select\\(\\{[^)]*?:\\s*${table}\\s*[,}]`, 'g'),
      new RegExp(`\\.query\\.${table}\\b`, 'g'),
    ];
    for (const path of sources(SRC)) {
      const text = readFileSync(path, 'utf8');
      for (const check of checks)
        for (const m of text.matchAll(check))
          found.push(`${relative(SRC, path)}:${text.slice(0, m.index).split('\n').length}`);
    }
    expect(found).toEqual([]);
  });
});

describe('Whombat House’s tables', () => {
  const tables = [house, houseAutomations, houseHaAutomations, houseHistory]
    .flatMap((m) => Object.entries(m))
    .filter((e): e is [string, PgTable] => is(e[1], PgTable));

  it('stay in the schema for drizzle-kit, until a later release drops them', () => {
    expect(tables.map(([, t]) => getTableName(t))).toContain('houses');
    const exported = new Map<string, unknown>(Object.entries(schema));
    for (const [name, table] of tables) expect(exported.get(name)).toBe(table);
  });

  it('are named nowhere else, by their symbols or in raw SQL, tests included', () => {
    const names = [...new Set(tables.flatMap(([name, t]) => [name, getTableName(t)]))];
    const named = new RegExp(`\\b(${names.join('|')})\\b`, 'g');
    const schemaDir = join(SRC, 'db', 'schema');
    const migrations = join(SRC, 'db', 'migrations');
    const found: string[] = [];
    for (const path of sources(SRC, [], true)) {
      if (path.startsWith(schemaDir) || path.startsWith(migrations)) continue;
      const text = readFileSync(path, 'utf8');
      for (const m of text.matchAll(named))
        found.push(`${relative(SRC, path)}:${text.slice(0, m.index).split('\n').length} ${m[0]}`);
    }
    expect(found).toEqual([]);
  });
});

function sources(dir: string, out: string[] = [], tests = false): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sources(path, out, tests);
    else if (
      /\.ts$/.test(entry.name) &&
      (tests || (!/\.test\.ts$/.test(entry.name) && !path.includes('/testing')))
    )
      out.push(path);
  }
  return out;
}
