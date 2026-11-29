/**
 * No write skips the backup's write barrier: outside the commit pipeline every `insert`, `update`, `delete` or
 * `transaction` on the pool goes through `dbWrite` (`db/writes.ts`), whose callback names its handle `w`. A direct
 * call on a `db` (`db.update(…)`, `services.db.transaction(…)`, `this.db.insert(…)`) is refused unless its file is
 * listed below with the reason it may write directly. Test files and test helpers seed their rows directly. Pure: it
 * reads the sources.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(__dirname, '..');

/** Files that may write on a `db` directly, how many times, and why. */
const ALLOWED: Record<string, { count: number; why: string }> = {
  'backups/make.ts': {
    count: 1,
    why: 'a read-only transaction: the snapshot every category of the person’s backup file is read from',
  },
  'council/run.ts': {
    count: 3,
    why: 'read-only transactions: a council and its members read with a `Tx` handle',
  },
  'council/tools.ts': { count: 1, why: 'a read-only transaction: a council read with a `Tx` handle' },
  'delegate/tools.ts': {
    count: 3,
    why: 'read-only transactions: a council and its members read with a `Tx` handle',
  },
};

/** Sources that never run on a box: tests and their helpers. */
function isTestSource(path: string): boolean {
  return (
    /\.test\.tsx?$/.test(path) ||
    path.startsWith(`test${sep}`) ||
    path.split(sep).includes('testing') ||
    /(^|[\\/])testing(-[\w-]+)?\.ts$/.test(path)
  );
}

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) sources(path, out);
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(path);
  }
  return out;
}

/** The text without comments (a `//` inside a string ends that line's check early, which only ever hides less). */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/\/\/.*$/gm, '');
}

/** A direct write: a receiver ending in `db` (`db`, `services.db`, `this.db`, …) calling a write method. */
const DIRECT = /(?<![\w$#.])(?:[\w$#]+\s*\.\s*)*db\s*\.\s*(insert|update|delete|transaction)\s*\(/g;

function directWrites(text: string): { line: number; method: string }[] {
  const clean = withoutComments(text);
  const found: { line: number; method: string }[] = [];
  for (const m of clean.matchAll(DIRECT)) {
    const line = clean.slice(0, m.index).split('\n').length;
    found.push({ line, method: m[1] as string });
  }
  return found;
}

describe('writes outside the commit pipeline wait at the write barrier', () => {
  it('finds direct writes and leaves the barrier-aware ones', () => {
    const text = [
      'await services.db.update(t).set({ a: 1 });',
      'await this.db',
      '  .insert(t)',
      '  .values(v);',
      'await db.transaction(async (tx) => tx.delete(t));',
      'await dbWrite(services.db, (w) => w.update(t).set({ a: 1 }));',
      '// db.delete(t) in a comment',
      'await tx.update(t).set({});',
      'seen.delete(id);',
      'await feedbackDb.update(t);',
    ].join('\n');
    expect(directWrites(text)).toEqual([
      { line: 1, method: 'update' },
      { line: 2, method: 'insert' },
      { line: 5, method: 'transaction' },
    ]);
  });

  it('refuses a direct write outside the list', () => {
    const offenders: string[] = [];
    const counts = new Map<string, number>();
    for (const path of sources(SRC)) {
      const rel = relative(SRC, path);
      if (isTestSource(rel)) continue;
      const found = directWrites(readFileSync(path, 'utf8'));
      if (found.length === 0) continue;
      const key = rel.split(sep).join('/');
      counts.set(key, found.length);
      if (!ALLOWED[key]) for (const f of found) offenders.push(`${key}:${f.line} db.${f.method}(…)`);
    }
    // A new write outside the pipeline goes through `dbWrite(db, (w) => w.…)` (db/writes.ts).
    expect(offenders).toEqual([]);
    for (const [file, { count }] of Object.entries(ALLOWED))
      expect([file, counts.get(file) ?? 0]).toEqual([file, count]);
  });
});
