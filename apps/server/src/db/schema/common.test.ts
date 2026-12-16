/**
 * The leftovers of `appliance_state`, `t3_watches`, `code_project_threads`, `code_project_settles`, `burrows` and
 * `messages` (docs/decisions/tidy-dead-code.md) are never named in SQL: the runtime reads and returns those rows through
 * their column sets and inserts leave the leftovers out, so a later release can drop them and a box rolled back to this
 * one still works. Whombat House's tables are left the same way:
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
  burrowColumns,
  burrows,
  codeProjectSettleColumns,
  codeProjectSettles,
  codeProjectThreadColumns,
  codeProjectThreads,
  messageColumns,
  messages,
  t3WatchColumns,
  t3Watches,
} from './index';

const db = drizzle.mock({ schema });
const SRC = join(__dirname, '..', '..');
const LEFTOVERS = /"(house_service_token_enc)"/;

describe('leftover columns', () => {
  it('whole-row reads and returns name only live columns', () => {
    const read = db.select(applianceStateColumns).from(applianceState).where(eq(applianceState.id, 1));
    const { sql } = read.toSQL();
    expect(sql).toContain('"');
    expect(sql).not.toMatch(LEFTOVERS);
    expect(Object.keys(applianceStateColumns)).toContain('claimDeviceId');
    expect(Object.keys(t3WatchColumns)).toContain('progress');
  });

  it('the T3 Code watches and thread records name none of what Projects, councils and checklists kept', () => {
    const watch = db.select(t3WatchColumns).from(t3Watches).toSQL().sql;
    expect(watch).toContain('"progress"');
    expect(watch).not.toMatch(/"(council_id|delegation_task_id|handed)"/);
    const thread = db.select(codeProjectThreadColumns).from(codeProjectThreads).toSQL().sql;
    expect(thread).toContain('"origin"');
    expect(thread).not.toMatch(
      /"(code_project_id|state|handed_at|handed_by|handed_how|taken_back_at|sends|work_kind|quiet_reason|quiet_since|settle_look_at)"/,
    );
    const settle = db.select(codeProjectSettleColumns).from(codeProjectSettles).toSQL().sql;
    expect(settle).toContain('"why"');
    expect(settle).not.toContain('"code_project_id"');
    const insert = db
      .insert(t3Watches)
      .values({
        burrowId: 'brw_1',
        connectionId: 'cnc_1',
        threadId: 'thread-1',
        title: 'A job',
        conversationId: 'cnv_1',
        agentId: 'prn_1',
        armedAt: new Date(0),
      })
      .toSQL().sql;
    expect(insert).toContain('"thread_id"');
    expect(insert).not.toMatch(/"(council_id|delegation_task_id|handed)"/);
  });

  it('a Whombat and a message name none of what the switches and the council’s cards kept', () => {
    const burrow = db.select(burrowColumns).from(burrows).toSQL().sql;
    expect(burrow).toContain('"time_zone"');
    expect(burrow).not.toMatch(/"(projects|software|software_setup)"/);
    const message = db.select(messageColumns).from(messages).toSQL().sql;
    expect(message).toContain('"job_result"');
    expect(message).not.toMatch(/"(moved_card|earlier_card)"/);
    const insert = db
      .insert(messages)
      .values({
        id: 'msg_1',
        burrowId: 'brw_1',
        conversationId: 'cnv_1',
        authorId: 'prn_1',
        createdAt: new Date(0),
        text: 'Hi',
      })
      .toSQL().sql;
    expect(insert).toContain('"text"');
    expect(insert).not.toMatch(/"(moved_card|earlier_card)"/);
    const burrowInsert = db.insert(burrows).values({ id: 'brw_1', name: 'Home', slug: 'home' }).toSQL().sql;
    expect(burrowInsert).not.toMatch(/"(projects|software|software_setup)"/);
  });

  it('inserts leave the leftover out', () => {
    const appliance = db.insert(applianceState).values({ id: 1 }).onConflictDoNothing().toSQL().sql;
    expect(appliance).toContain('"claim_device_id"');
    expect(appliance).not.toMatch(LEFTOVERS);
  });

  it('no runtime source reads a table with leftovers whole', () => {
    const schemaDir = join(SRC, 'db', 'schema');
    const found: string[] = [];
    for (const path of sources(SRC)) {
      const text = readFileSync(path, 'utf8');
      for (const at of wholeReads(text, path.startsWith(schemaDir)))
        found.push(`${relative(SRC, path)}:${text.slice(0, at).split('\n').length}`);
    }
    expect(found).toEqual([]);
  });

  it('finds a whole read under another name, and a whole row next to other fields', () => {
    const renamed = [
      "import { burrows as burrowsTable } from '../db/schema/index';",
      'const [burrow] = await tx.select().from(burrowsTable).where(eq(burrowsTable.id, id));',
    ].join('\n');
    expect(wholeReads(renamed)).toHaveLength(1);
    // Inside `db/`, the schema is `./schema/index` or `./schema`; inside `db/schema`, a sibling file.
    const inDb = "import { messages as m } from './schema/index';\nconst rows = await db.select().from(m);";
    expect(wholeReads(inDb)).toHaveLength(1);
    const inDbBare = "import { burrows as b } from './schema';\nconst rows = await db.select().from(b);";
    expect(wholeReads(inDbBare)).toHaveLength(1);
    const sibling =
      "import { messages as m } from './conversations';\nconst rows = await db.select().from(m);";
    expect(wholeReads(sibling, true)).toHaveLength(1);
    expect(wholeReads(sibling)).toEqual([]);
    const local = 'const m = messages;\nconst rows = await db.select().from(m);';
    expect(wholeReads(local)).toHaveLength(1);
    const nested = 'const rows = await db.select({ n: count(), row: messages }).from(messages);';
    expect(wholeReads(nested)).toHaveLength(1);
    const short = 'const rows = await db.select({ id: dispatches.id, messages }).from(dispatches);';
    expect(wholeReads(short)).toHaveLength(1);
    const columns = 'const rows = await db.select({ n: count(), id: messages.id }).from(messages);';
    expect(wholeReads(columns)).toEqual([]);
    expect(wholeReads('await db.select(messageColumns).from(messages);')).toEqual([]);
  });
});

/** The tables with leftover columns, by their schema names. */
const LEFTOVER_TABLES = [
  'applianceState',
  't3Watches',
  'codeProjectThreads',
  'codeProjectSettles',
  'burrows',
  'messages',
];

/**
 * The names a source gives those tables: their own, what an import renames them to (`burrows as burrowsTable`), a
 * namespace's (`schema.messages`) and a `const` that holds one (`const m = messages;`). The schema is a module whose
 * path has a `schema` folder or file (`../db/schema/index`, `./schema` from `db/`), and for a file inside the schema
 * (`inSchema`) also a sibling (`./conversations`).
 */
function tableNames(text: string, inSchema: boolean): string[] {
  const names = new Set(LEFTOVER_TABLES);
  const spec = `(?:[^'"]*/schema(?:/[^'"]*)?${inSchema ? '|\\./[\\w-]+' : ''})`;
  const fromSchema = `\\s*from\\s*['"]${spec}['"]`;
  for (const m of text.matchAll(new RegExp(`\\bimport\\s*\\{([^}]*)\\}${fromSchema}`, 'g')))
    for (const part of (m[1] ?? '').split(',')) {
      const [name, as] = part.trim().split(/\s+as\s+/);
      if (name && as && LEFTOVER_TABLES.includes(name)) names.add(as.trim());
    }
  for (const m of text.matchAll(new RegExp(`\\bimport\\s*\\*\\s*as\\s+(\\w+)${fromSchema}`, 'g')))
    for (const table of LEFTOVER_TABLES) names.add(`${m[1]}.${table}`);
  for (const m of text.matchAll(/\bconst\s+(\w+)\s*=\s*([\w.]+)\s*;/g))
    if (m[1] && m[2] && names.has(m[2])) names.add(m[1]);
  return [...names];
}

/** The text inside the parentheses that open at `open`, up to the one that closes them. */
function argumentAt(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

/** Where a source reads or returns a table with leftovers whole (offsets into `text`); `inSchema`: see `tableNames`. */
function wholeReads(text: string, inSchema = false): number[] {
  const table = `(?:${tableNames(text, inSchema)
    .map((n) => n.replace(/[.$]/g, '\\$&'))
    .join('|')})`;
  const at: number[] = [];
  // Up to the table, never past another query's select: `Promise.all` lists several queries without a semicolon.
  const sameQuery = '(?:(?!\\.select(?:Distinct)?\\()[^;])*?';
  const checks = [
    new RegExp(
      `\\.select(?:Distinct)?\\(\\s*\\)${sameQuery}\\.(from|innerJoin|leftJoin|rightJoin|fullJoin)\\(${table}\\b`,
      'g',
    ),
    new RegExp(`\\.(update|insert|delete)\\(${table}\\)[^;]*?\\.returning\\(\\s*\\)`, 'g'),
    new RegExp(`\\.query\\.${table}\\b`, 'g'),
  ];
  for (const check of checks) for (const m of text.matchAll(check)) at.push(m.index);
  // A field of a select that is the whole table (`row: messages`, or `{ messages }`), its parentheses counted: a
  // field before it may call something (`n: count()`).
  const whole = new RegExp(`(?:[{,]|:)\\s*${table}\\s*[,}]`);
  for (const m of text.matchAll(/\bselect(?:Distinct)?\(\s*\{/g)) {
    const open = m.index + m[0].indexOf('(');
    if (whole.test(argumentAt(text, open))) at.push(m.index);
  }
  return at;
}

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
