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

/**
 * Files that may call `transaction` on a `db` directly, how many times, and why. Each call must declare itself read-only
 * to Postgres (`{ accessMode: 'read only' }`), so a write slipped into one fails instead of skipping the barrier.
 */
const READ_ONLY: Record<string, { count: number; why: string }> = {
  'backups/make.ts': {
    count: 1,
    why: 'the snapshot every category of the person’s backup file is read from',
  },
  'council/run.ts': { count: 3, why: 'a council and its members read with a `Tx` handle' },
  'council/tools.ts': { count: 1, why: 'a council read with a `Tx` handle' },
  'delegate/tools.ts': { count: 3, why: 'a council and its members read with a `Tx` handle' },
};

/**
 * Files that may write without waiting for a backup's hold (`dbWriteNow`), how many times, and why. Such a write
 * touches no files: a hold protects the match between rows and files, and a row alone is in the snapshot or not.
 */
const NO_WAIT: Record<string, { count: number; why: string }> = {
  'managed/trust-claim.ts': {
    count: 3,
    why: 'the counts of wrong tries and begun claims: a verdict never waits for the database, so they must not wait for a hold',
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

/**
 * The code alone: comments and the contents of strings, template literals and regular expressions become spaces (line
 * breaks stay), so offsets and line numbers still match the source. A string like `'image/*'` then can't start a comment that
 * hides real code, and a `//` in a string can't hide the rest of its line. A template's `${…}` stays code.
 */
function codeOnly(text: string): string {
  const out = text.split('');
  const blank = (from: number, to: number) => {
    for (let i = from; i < to; i++) if (out[i] !== '\n') out[i] = ' ';
  };
  /** For each open `${`: how many `{` are open inside it. */
  const templates: number[] = [];
  /** The last character of code that isn't a space, to tell a regular expression from a division. */
  let last = '';
  let lastWord = '';
  let i = 0;
  const n = text.length;
  /** Scans a template literal's text from `i` (after its opening backtick) to its end or to a `${`. */
  const templateText = () => {
    const from = i;
    while (i < n) {
      const c = text[i];
      if (c === '\\') i += 2;
      else if (c === '`') {
        blank(from, i);
        i++;
        last = '`';
        return;
      } else if (c === '$' && text[i + 1] === '{') {
        blank(from, i);
        i += 2;
        templates.push(0);
        last = '{';
        return;
      } else i++;
    }
    blank(from, n);
  };
  while (i < n) {
    const c = text[i] as string;
    const next = text[i + 1];
    if (c === '/' && next === '/') {
      const end = text.indexOf('\n', i);
      const to = end === -1 ? n : end;
      blank(i, to);
      i = to;
    } else if (c === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const to = end === -1 ? n : end + 2;
      blank(i, to);
      i = to;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && text[j] !== c && text[j] !== '\n') j += text[j] === '\\' ? 2 : 1;
      blank(i + 1, Math.min(j, n));
      i = j + 1;
      last = c;
    } else if (c === '`') {
      i++;
      templateText();
    } else if (
      c === '/' &&
      (!last ||
        /[(,=:[!&|?{};+\-*%<>~^]/.test(last) ||
        /^(return|typeof|case|in|of|delete|void|throw|new|await|yield)$/.test(lastWord))
    ) {
      // A regular expression: up to its closing `/` outside a character class, then its flags.
      let j = i + 1;
      let inClass = false;
      while (j < n && text[j] !== '\n') {
        const r = text[j];
        if (r === '\\') j += 2;
        else {
          if (r === '[') inClass = true;
          else if (r === ']') inClass = false;
          else if (r === '/' && !inClass) break;
          j++;
        }
      }
      blank(i + 1, Math.min(j, n));
      i = j + 1;
      last = '/';
    } else {
      if (templates.length > 0 && c === '{')
        templates[templates.length - 1] = (templates.at(-1) as number) + 1;
      if (templates.length > 0 && c === '}') {
        if (templates.at(-1) === 0) {
          templates.pop();
          i++;
          templateText();
          continue;
        }
        templates[templates.length - 1] = (templates.at(-1) as number) - 1;
      }
      if (!/\s/.test(c)) {
        if (/[\w$]/.test(c)) lastWord = /[\w$]/.test(text[i - 1] ?? '') ? lastWord + c : c;
        else lastWord = '';
        last = c;
      }
      i++;
    }
  }
  return out.join('');
}

/** A direct write: a receiver ending in `db` (`db`, `services.db`, `this.db`, `this.#db`, …) calling a write method. */
const DIRECT = /(?<![\w$#.])(?:[\w$#]+\s*\.\s*)*#?db\s*\.\s*(insert|update|delete|transaction)\s*\(/g;

/** A write that never waits for a hold. */
const NOW = /(?<![\w$#.])dbWriteNow\s*\(/g;

/** The option that makes a transaction read-only in Postgres. */
const READ_ONLY_OPTION = /accessMode\s*:\s*['"]read only['"]/;

interface Found {
  line: number;
  method: string;
  /** For a transaction: whether its call declares itself read-only. */
  readOnly?: boolean;
}

/** Where the call whose `(` ends at `open` closes, in code with strings and comments blanked. */
function closingParen(clean: string, open: number): number {
  let depth = 0;
  for (let i = open; i < clean.length; i++) {
    if (clean[i] === '(') depth++;
    else if (clean[i] === ')' && --depth === 0) return i;
  }
  return clean.length;
}

function directWrites(text: string): Found[] {
  const clean = codeOnly(text);
  const found: Found[] = [];
  for (const m of clean.matchAll(DIRECT)) {
    const line = clean.slice(0, m.index).split('\n').length;
    const method = m[1] as string;
    if (method !== 'transaction') {
      found.push({ line, method });
      continue;
    }
    const open = m.index + m[0].length - 1;
    const call = text.slice(open, closingParen(clean, open) + 1);
    found.push({ line, method, readOnly: READ_ONLY_OPTION.test(call) });
  }
  return found;
}

function noWaitWrites(text: string): number {
  return [...codeOnly(text).matchAll(NOW)].length;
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
      'await this.#db.update(t).set({});',
      '/* db.insert(t) */ await #db.delete(t);',
    ].join('\n');
    expect(directWrites(text)).toEqual([
      { line: 1, method: 'update' },
      { line: 2, method: 'insert' },
      { line: 5, method: 'transaction', readOnly: false },
      { line: 11, method: 'update' },
      { line: 12, method: 'delete' },
    ]);
  });

  it('sees code after strings that look like comments, and none inside strings', () => {
    const text = [
      "const headers = { Accept: '*/*' };",
      'await db.update(t).set({ a: 1 });',
      "const types = ['image/*', '/:provider/*'];",
      'await db.insert(t).values(v);',
      "const url = 'https://example.com/db.delete(t)'; await db.delete(t);",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the source of a template literal, as a test input
      'const s = `/* ${await db.transaction((tx) => read(tx))} */ db.update(t)`;',
      'const re = /[\'"]/; await db.delete(t);',
      'const half = a / 2; const r = b / 3; await db.update(t);',
      "'*/'; /* a real comment with db.update(t) */ await db.insert(t);",
    ].join('\n');
    expect(directWrites(text).map((f) => [f.line, f.method])).toEqual([
      [2, 'update'],
      [4, 'insert'],
      [5, 'delete'],
      [6, 'transaction'],
      [7, 'delete'],
      [8, 'update'],
      [9, 'insert'],
    ]);
  });

  it('tells a read-only transaction from one that may write', () => {
    const text = [
      'await db.transaction((tx) => load(tx));',
      "await db.transaction((tx) => load(tx, f(1)), { accessMode: 'read only' });",
      "await db.transaction(async (tx) => {\n  await load(tx, ')');\n}, { isolationLevel: 'repeatable read', accessMode: 'read only' });",
      "await db.transaction((tx) => load(tx)); const o = { accessMode: 'read only' };",
    ].join('\n');
    expect(directWrites(text).map((f) => f.readOnly)).toEqual([false, true, true, false]);
  });

  it('refuses a direct write outside the lists', () => {
    const offenders: string[] = [];
    const transactions = new Map<string, number>();
    const noWait = new Map<string, number>();
    for (const path of sources(SRC)) {
      const rel = relative(SRC, path);
      if (isTestSource(rel)) continue;
      const key = rel.split(sep).join('/');
      const text = readFileSync(path, 'utf8');
      if (key !== 'db/writes.ts') noWait.set(key, noWaitWrites(text));
      for (const f of directWrites(text)) {
        if (f.method === 'transaction' && READ_ONLY[key]) {
          transactions.set(key, (transactions.get(key) ?? 0) + 1);
          if (!f.readOnly)
            offenders.push(`${key}:${f.line} db.transaction(…) without { accessMode: 'read only' }`);
        } else offenders.push(`${key}:${f.line} db.${f.method}(…)`);
      }
    }
    // A new write outside the pipeline goes through `dbWrite(db, (w) => w.…)` (db/writes.ts).
    expect(offenders).toEqual([]);
    for (const [file, { count }] of Object.entries(READ_ONLY))
      expect([file, transactions.get(file) ?? 0]).toEqual([file, count]);
    // A write that doesn't wait for a hold is listed, with its reason, like a direct one.
    const unlisted = [...noWait].filter(([file, count]) => count > 0 && !NO_WAIT[file]);
    expect(unlisted).toEqual([]);
    for (const [file, { count }] of Object.entries(NO_WAIT))
      expect([file, noWait.get(file) ?? 0]).toEqual([file, count]);
  });
});
