/**
 * No write skips the backup's write barrier: outside the commit pipeline every `insert`, `update`, `delete` or
 * `transaction` on the pool goes through `dbWrite` (`db/writes.ts`), whose callback names its handle `w`. A direct
 * call on a `db` (`db.update(…)`, `services.db.transaction(…)`, `this.db.insert(…)`, raw SQL that isn't a plain read)
 * is refused unless its file is listed below with the reason it may write directly, and so is a write through a
 * helper's parameter that may be the pool (`tx: Tx | Db`): a helper that writes takes a `Tx`. Test files and test
 * helpers seed their rows directly. Pure: it reads the sources.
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
  'managed/trust-base.ts': {
    count: 1,
    why: 'the box’s one state row, made on its first start, which a claim’s verdict reads and must not wait for',
  },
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
  // It reads every server source on each run, so it notes the ranges to blank and builds the result once.
  const blanks: number[] = [];
  const blank = (from: number, to: number) => {
    if (to > from) blanks.push(from, to);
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
        lastWord = '';
        return;
      } else if (c === '$' && text[i + 1] === '{') {
        blank(from, i);
        i += 2;
        templates.push(0);
        last = '{';
        lastWord = '';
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
      lastWord = '';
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
      lastWord = '';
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
      if (!isSpace(text, i)) {
        if (isWordChar(text, i)) lastWord = isWordChar(text, i - 1) ? lastWord + c : c;
        else lastWord = '';
        last = c;
      }
      i++;
    }
  }
  const parts: string[] = [];
  let at = 0;
  for (let k = 0; k < blanks.length; k += 2) {
    const from = blanks[k] as number;
    const to = blanks[k + 1] as number;
    parts.push(text.slice(at, from), text.slice(from, to).replace(/[^\n]/g, ' '));
    at = to;
  }
  parts.push(text.slice(at));
  return parts.join('');
}

/** `/\s/` for the character at `i`, without a regular expression for the common ASCII ones. */
function isSpace(text: string, i: number): boolean {
  const code = text.charCodeAt(i);
  if (code < 128) return code === 32 || (code >= 9 && code <= 13);
  return /\s/.test(text[i] as string);
}

/** `/[\w$]/` for the character at `i` (false past either end). */
function isWordChar(text: string, i: number): boolean {
  const code = text.charCodeAt(i);
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36
  );
}

/**
 * A direct write: a receiver ending in `db` (`db`, `services.db`, `this.db`, `this.#db`, …) calling a write method, or
 * running raw SQL that isn't a plain read.
 */
/** A call's type arguments (`execute<Row>(…)`, `sql<{ n: number }[]>\`…\``), with two levels of `<…>` inside. */
const TYPE_ARGS = String.raw`(?:\s*<(?:[^<>]|<(?:[^<>]|<[^<>]*>)*>)*>)?`;

/** The write methods, with type arguments allowed before the call's `(`. */
const WRITE_CALL = String.raw`\s*\.\s*(insert|update|delete|transaction|execute)${TYPE_ARGS}\s*\(`;

const DIRECT = new RegExp(String.raw`(?<![\w$#.])(?:[\w$#]+\s*\.\s*)*#?db${WRITE_CALL}`, 'g');

/**
 * The raw postgres.js client's calls that may write: a tagged template, `begin`, `unsafe` or `reserve`, after the
 * client's type arguments if any. `RAW` is the client as a member (`services.sql`, `deps.sql`, `this.services.sql`, …);
 * a bare `sql` there is drizzle's template, which only builds a statement for a `db` call.
 */
const RAW_CALL = String.raw`${TYPE_ARGS}\s*(?:(\`)|\.\s*(begin|unsafe|reserve)\s*\()`;
const RAW = new RegExp(String.raw`(?<![\w$#.])(?:[\w$#]+\s*\.\s*)+sql${RAW_CALL}`, 'g');

/** A parameter typed as the raw client (`sql: Sql`): its calls write past the barrier as `services.sql`'s would. */
const RAW_PARAM = /(?<![\w$#.])([\w$]+)\s*\??\s*:\s*Sql\s*(?=[,)=])/g;

/**
 * Files that may use the raw client in a way that may write, how many times, and why. None of them runs while a
 * backup holds writes, and none writes rows next to files.
 */
const RAW_ALLOWED: Record<string, { count: number; why: string }> = {
  'automations/engine/lock.ts': {
    count: 1,
    why: 'a session of its own that only takes and checks the engine’s advisory lock; it writes no rows',
  },
  'db/migrate.ts': {
    count: 2,
    why: 'the migrations and backfills, run when the server starts before anything else of it runs, or by a script',
  },
};

/** A write that never waits for a hold. */
const NOW = /(?<![\w$#.])dbWriteNow\s*\(/g;

/** The option that makes a transaction read-only in Postgres. */
const READ_ONLY_OPTION = /accessMode\s*:\s*['"]read only['"]/g;

/**
 * A parameter whose type lets the pool in (`Db`, `Database`, `Services['db']`, alone or in a union with `Tx`): a helper
 * that writes on it writes on the pool when it is handed one. `Pick<Db, 'select'>` only reads, and doesn't match.
 */
const POOL_PARAM =
  /(?<![\w$#.])([\w$]+)\s*\??\s*:\s*(?:[\w$.]+(?:\[\s*['"]\w+['"]\s*\])?\s*\|\s*)*(?:Db|Database|Services\s*\[\s*['"]db['"]\s*\])(?:\s*\|\s*[\w$.]+(?:\[\s*['"]\w+['"]\s*\])?)*\s*(?=[,)=])/g;

interface Found {
  line: number;
  method: string;
  /** For a transaction: whether its call declares itself read-only. */
  readOnly?: boolean;
  /** For a write through a helper's parameter that may be the pool: the parameter's name. */
  via?: string;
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

/** Whether the call's own code (not a comment or a string in it) sets `accessMode: 'read only'`. */
function declaresReadOnly(text: string, clean: string, from: number, to: number): boolean {
  for (const m of text.slice(from, to).matchAll(READ_ONLY_OPTION))
    if (clean.startsWith('accessMode', from + m.index)) return true;
  return false;
}

/** Raw SQL that only reads: a `sql` template that starts with `select` or `with` and names no statement that writes. */
function readsOnly(call: string): boolean {
  return (
    /^\(\s*sql\s*`\s*(select|with)\b/i.test(call) && !/\b(insert|update|delete|merge|truncate)\b/i.test(call)
  );
}

/** Where the tagged template whose opening backtick is at `open` ends (its closing backtick), past any `${…}`. */
function closingTick(clean: string, open: number): number {
  for (let i = open + 1; i < clean.length; i++) {
    if (clean[i] === '`') return i;
    if (clean[i] === '$' && clean[i + 1] === '{') {
      let depth = 0;
      for (i++; i < clean.length; i++) {
        if (clean[i] === '{') depth++;
        else if (clean[i] === '}' && --depth === 0) break;
      }
    }
  }
  return clean.length;
}

/** SQL text that only reads: it starts with `select` or `with` and names no statement that writes. */
function plainRead(query: string): boolean {
  return /^\s*(select|with)\b/i.test(query) && !/\b(insert|update|delete|merge|truncate)\b/i.test(query);
}

/**
 * A raw client's call found at `m` that may write: a template that isn't a plain read, a transaction (`begin`) whose
 * options don't say `read only`, an `unsafe` whose text isn't a plain read, any `reserve` (its session can run
 * anything). Null for one that only reads.
 */
function rawAt(text: string, clean: string, m: RegExpMatchArray, via?: string): Found | null {
  const at = m.index as number;
  const line = clean.slice(0, at).split('\n').length;
  const extra = via ? { via } : {};
  const end = at + m[0].length;
  if (m[1] === '`') {
    const query = text.slice(end, closingTick(clean, end - 1));
    return plainRead(query) ? null : { line, method: 'template', ...extra };
  }
  const method = m[2] as string;
  const call = text.slice(end - 1, closingParen(clean, end - 1) + 1);
  if (method === 'begin' && /^\(\s*['"`][^'"`]*\bread only\b/i.test(call)) return null;
  if (method === 'unsafe' && /^\(\s*['"`]/.test(call) && plainRead(call.replace(/^\(\s*['"`]/, '')))
    return null;
  return { line, method, ...extra };
}

/** A write call found at `m`: its line, and for a transaction or raw SQL what the call itself says. */
function writeAt(text: string, clean: string, m: RegExpMatchArray, via?: string): Found | null {
  const at = m.index as number;
  const line = clean.slice(0, at).split('\n').length;
  const method = m[1] as string;
  const extra = via ? { via } : {};
  if (method !== 'transaction' && method !== 'execute') return { line, method, ...extra };
  const open = at + m[0].length - 1;
  const close = closingParen(clean, open) + 1;
  if (method === 'execute') return readsOnly(text.slice(open, close)) ? null : { line, method, ...extra };
  return { line, method, readOnly: declaresReadOnly(text, clean, open, close), ...extra };
}

/**
 * The part of the code a parameter is seen in: from the end of its parameter list to the end of its function's body
 * (a block, or an arrow's expression). Null when the match isn't a parameter (an object type's field, say).
 */
function paramScope(clean: string, from: number): [number, number] | null {
  const n = clean.length;
  let depth = 0;
  let i = from;
  // The end of the parameter list.
  for (; i < n; i++) {
    const c = clean[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) {
        if (c !== ')') return null;
        break;
      }
      depth--;
    } else if (c === ';' && depth === 0) return null;
  }
  const params = i;
  i = skipSpace(clean, i + 1);
  // A return type (an object type's `{` is no body), then the body: `{` or `=>`.
  if (clean[i] === ':') i = skipSpace(clean, skipType(clean, i + 1));
  let arrow = false;
  if (clean.startsWith('=>', i)) {
    arrow = true;
    i = skipSpace(clean, i + 2);
  } else if (clean[i] !== '{') return null;
  if (clean[i] === '{') {
    for (depth = 0; i < n; i++) {
      if (clean[i] === '{') depth++;
      else if (clean[i] === '}' && --depth === 0) return [params, i + 1];
    }
    return [params, n];
  }
  if (!arrow) return null;
  for (depth = 0; i < n; i++) {
    const c = clean[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) break;
      depth--;
    } else if ((c === ';' || c === ',') && depth === 0) break;
  }
  return [params, i];
}

function skipSpace(clean: string, i: number): number {
  while (i < clean.length && /\s/.test(clean[i] as string)) i++;
  return i;
}

/** Past the bracketed group that opens at `i` (`(…)`, `[…]`, `{…}`, `<…>`). */
function skipGroup(clean: string, i: number): number {
  const stack: string[] = [];
  const close: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };
  for (; i < clean.length; i++) {
    const c = clean[i] as string;
    if (close[c]) stack.push(close[c]);
    else if (c === stack.at(-1)) {
      stack.pop();
      if (!stack.length) return i + 1;
    }
  }
  return clean.length;
}

/**
 * Past a type annotation that starts at `i` (a return type): names with their type arguments and `[]`, object, tuple
 * and parenthesized types, string literal types, joined by `|`, `&`, `.`, a function type's `=>` after its parameters,
 * and words in a row (`keyof T`, `x is T`, `asserts x`). Stops at what can't continue a type: a body's `{`, `=>`, `;`.
 */
function skipType(clean: string, i: number): number {
  const n = clean.length;
  let afterParams = false;
  for (;;) {
    i = skipSpace(clean, i);
    const c = clean[i] as string;
    if (c === '|' || c === '&') i++;
    else if (c === '{' || c === '(' || c === '[') {
      afterParams = c === '(';
      i = skipSpace(clean, skipGroup(clean, i));
      while (clean[i] === '[') i = skipSpace(clean, skipGroup(clean, i));
      if (afterParams && clean.startsWith('=>', i)) i += 2;
      else if (!/[|&]/.test(clean[i] ?? '')) return i;
    } else if (c === "'" || c === '"' || c === '`') {
      const end = clean.indexOf(c, i + 1);
      i = skipSpace(clean, end === -1 ? n : end + 1);
      if (!/[|&]/.test(clean[i] ?? '')) return i;
    } else if (/[\w$]/.test(c)) {
      while (i < n && /[\w$.]/.test(clean[i] as string)) i++;
      i = skipSpace(clean, i);
      if (clean[i] === '<') i = skipSpace(clean, skipGroup(clean, i));
      while (clean[i] === '[') i = skipSpace(clean, skipGroup(clean, i));
      // Another word, an operator or the end of the type.
      if (!/[\w$|&]/.test(clean[i] ?? '')) return i;
    } else return i;
  }
}

/** Writes through a helper's parameter whose type lets the pool in (`tx: Tx | Db` … `tx.delete(t)`). */
function poolParamWrites(text: string, clean: string): Found[] {
  const found: Found[] = [];
  for (const p of text.matchAll(POOL_PARAM)) {
    const name = p[1] as string;
    // A parameter named `db` is seen as a direct write already; a match in a comment or a string is no parameter.
    if (name === 'db' || !clean.startsWith(name, p.index)) continue;
    const scope = paramScope(clean, (p.index as number) + p[0].length);
    if (!scope) continue;
    const body = clean.slice(0, scope[1]);
    const use = new RegExp(String.raw`(?<![\w$#.])${name.replace(/\$/g, '\\$')}${WRITE_CALL}`, 'g');
    use.lastIndex = scope[0];
    for (let m = use.exec(body); m; m = use.exec(body)) {
      const f = writeAt(text, clean, m, name);
      if (f) found.push(f);
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

/** Raw client calls that may write: on the client as a member, and on a helper's parameter typed as the client. */
function rawWrites(text: string, clean = codeOnly(text)): Found[] {
  const found: Found[] = [];
  for (const m of clean.matchAll(RAW)) {
    const f = rawAt(text, clean, m);
    if (f) found.push(f);
  }
  for (const p of clean.matchAll(RAW_PARAM)) {
    const name = p[1] as string;
    const scope = paramScope(clean, (p.index as number) + p[0].length);
    if (!scope) continue;
    const use = new RegExp(String.raw`(?<![\w$#.])${name.replace(/\$/g, '\\$')}${RAW_CALL}`, 'g');
    use.lastIndex = scope[0];
    const body = clean.slice(0, scope[1]);
    for (let m = use.exec(body); m; m = use.exec(body)) {
      const f = rawAt(text, clean, m, name);
      if (f) found.push(f);
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

function directWrites(text: string, clean = codeOnly(text)): Found[] {
  const found: Found[] = [];
  for (const m of clean.matchAll(DIRECT)) {
    const f = writeAt(text, clean, m);
    if (f) found.push(f);
  }
  return found;
}

function noWaitWrites(text: string, clean = codeOnly(text)): number {
  return [...clean.matchAll(NOW)].length;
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

  it('sees code after strings that look like comments or divisions, and none inside strings', () => {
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
    // A division after a string, a template or a regular expression starts no regular expression.
    const division = [
      "return 'x' / 2; db.update(t);",
      'return `x` / 2; db.delete(t);',
      'return /x/ / 2; db.insert(t);',
    ].join('\n');
    expect(directWrites(division).map((f) => [f.line, f.method])).toEqual([
      [1, 'update'],
      [2, 'delete'],
      [3, 'insert'],
    ]);
  });

  it('refuses raw SQL on the pool unless it only reads', () => {
    const text = [
      'await db.execute(sql`delete from t where id = 1`);',
      'await services.db.execute(sql`select 1 from t where id = 1`);',
      "await this.db.execute(gone('t'));",
      'await db.execute(sql`with d as (delete from t returning id) select count(*) from d`);',
      'await tx.execute(sql`delete from t`);',
    ].join('\n');
    expect(directWrites(text).map((f) => [f.line, f.method])).toEqual([
      [1, 'execute'],
      [3, 'execute'],
      [4, 'execute'],
    ]);
  });

  it('sees writes through a helper’s parameter that may be the pool', () => {
    const text = [
      'async function prune(tx: Tx | Db): Promise<void> {',
      '  await tx.execute(sql`delete from t`);',
      '  await tx.execute(sql`select 1`);',
      '}',
      'async function mark(tx: Tx) {',
      '  await tx.update(t).set({});',
      '}',
      "protected async state(tx: Tx | Services['db'] = this.db) {",
      '  await tx.insert(t).values(v).onConflictDoNothing();',
      '}',
      'const drop = async (pool: Database) => pool.delete(t);',
      "function read(tx: Pick<Db, 'select'>) { return tx.select().from(t); }",
      'function other(tx: Tx) { return tx.delete(t); }',
      'interface Opts { tx: Db; }',
      'async function guarded(pool: Db) { await dbWrite(pool, (w) => w.update(t).set({})); }',
    ].join('\n');
    const clean = codeOnly(text);
    expect(poolParamWrites(text, clean).map((f) => [f.line, f.via, f.method])).toEqual([
      [2, 'tx', 'execute'],
      [9, 'tx', 'insert'],
      [11, 'pool', 'delete'],
    ]);
    // The helper's body is found past its return type, an inline object type too.
    const typed = [
      'async function a(tx: Tx | Db): Promise<{ ok: boolean }> {',
      '  await tx.delete(t);',
      '}',
      'function b(tx: Db): { ok: boolean } {',
      '  tx.update(t);',
      '  return { ok: true };',
      '}',
      'const c = (tx: Db): { n: number }[] => tx.insert(t);',
      "function d(tx: Db): 'a' | { b: [number, string] } | (() => void) {",
      '  tx.execute(sql`delete from t`);',
      '}',
      'function e(tx: Db): tx is Db { return tx.delete(t); }',
      'interface F { g(tx: Db): { ok: boolean }; }',
      'function h(tx: Tx) { return tx.delete(t); }',
    ].join('\n');
    expect(poolParamWrites(typed, codeOnly(typed)).map((f) => [f.line, f.method])).toEqual([
      [2, 'delete'],
      [5, 'update'],
      [8, 'insert'],
      [10, 'execute'],
      [12, 'delete'],
    ]);
  });

  it('sees typed calls: type arguments before the call’s parenthesis', () => {
    const text = [
      'await db.execute<{ id: string }>(sql`delete from t returning id`);',
      'const [row] = await this.db.execute<Row>(sql`select id from t`);',
      'await services.db.transaction<number>(async (tx) => tx.update(t).set({}));',
      "await db.transaction<Map<string, Array<Row>>>((tx) => load(tx), { accessMode: 'read only' });",
      'await db.execute<{ n: number }[]>(gone(t));',
    ].join('\n');
    expect(directWrites(text)).toEqual([
      { line: 1, method: 'execute' },
      { line: 3, method: 'transaction', readOnly: false },
      { line: 4, method: 'transaction', readOnly: true },
      { line: 5, method: 'execute' },
    ]);
    const helper = [
      'async function prune(tx: Tx | Db) {',
      '  await tx.execute<{ id: string }>(sql`delete from t`);',
      '  await tx.execute<{ id: string }>(sql`select id from t`);',
      '}',
    ].join('\n');
    expect(poolParamWrites(helper, codeOnly(helper)).map((f) => [f.line, f.method])).toEqual([
      [2, 'execute'],
    ]);
  });

  it('sees the raw client write past the barrier, and lets its plain reads through', () => {
    const text = [
      'await services.sql`update t set a = 1`;',
      'const rows = await this.services.sql<{ n: number }[]>`select count(*)::int as n from t`;',
      'await deps.sql.begin(async (tx) => tx`delete from t`);',
      "await services.sql.begin('isolation level repeatable read read only', (tx) => read(tx));",
      "await this.sql.unsafe('truncate t');",
      "await pool.sql.unsafe('select 1');",
      'const session = await services.sql.reserve();',
      'await services.sql`select id from t for update`;',
      'const q = sql`delete from t`; await db.execute(q);',
      'await services.sql.end({ timeout: 5 });',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the source of a template literal, as a test input
      'await services.sql`select ${f({ a: 1 })} from t`; await services.sql<Row[]>`insert into t values (1)`;',
    ].join('\n');
    expect(rawWrites(text).map((f) => [f.line, f.method])).toEqual([
      [1, 'template'],
      [3, 'begin'],
      [5, 'unsafe'],
      [7, 'reserve'],
      [8, 'template'],
      [11, 'template'],
    ]);
    const helper = [
      'export async function takeLock(sql: Sql): Promise<Session | null> {',
      '  const reserved = await sql.reserve();',
      '  await sql`select pg_try_advisory_lock(1)`;',
      '  await sql<{ n: number }[]>`delete from t`;',
      '}',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the source of a template literal, as a test input
      'function build(id: string) { return sql`update t set a = ${id}`; }',
    ].join('\n');
    expect(rawWrites(helper).map((f) => [f.line, f.via, f.method])).toEqual([
      [2, 'sql', 'reserve'],
      [4, 'sql', 'template'],
    ]);
  });

  it('tells a read-only transaction from one that may write', () => {
    const text = [
      'await db.transaction((tx) => load(tx));',
      "await db.transaction((tx) => load(tx, f(1)), { accessMode: 'read only' });",
      "await db.transaction(async (tx) => {\n  await load(tx, ')');\n}, { isolationLevel: 'repeatable read', accessMode: 'read only' });",
      "await db.transaction((tx) => load(tx)); const o = { accessMode: 'read only' };",
      "await db.transaction((tx) => load(tx) /* , { accessMode: 'read only' } */);",
      'await db.transaction((tx) => load(tx, "accessMode: \'read only\'"));',
    ].join('\n');
    expect(directWrites(text).map((f) => f.readOnly)).toEqual([false, true, true, false, false, false]);
  });

  it('refuses a direct write outside the lists', () => {
    const offenders: string[] = [];
    const transactions = new Map<string, number>();
    const noWait = new Map<string, number>();
    const raw = new Map<string, number>();
    for (const path of sources(SRC)) {
      const rel = relative(SRC, path);
      if (isTestSource(rel)) continue;
      const key = rel.split(sep).join('/');
      const text = readFileSync(path, 'utf8');
      const clean = codeOnly(text);
      if (key !== 'db/writes.ts') noWait.set(key, noWaitWrites(text, clean));
      for (const f of poolParamWrites(text, clean))
        offenders.push(`${key}:${f.line} ${f.via}.${f.method}(…) on a parameter that may be the pool`);
      for (const f of directWrites(text, clean)) {
        if (f.method === 'transaction' && READ_ONLY[key]) {
          transactions.set(key, (transactions.get(key) ?? 0) + 1);
          if (!f.readOnly)
            offenders.push(`${key}:${f.line} db.transaction(…) without { accessMode: 'read only' }`);
        } else offenders.push(`${key}:${f.line} db.${f.method}(…)`);
      }
      for (const f of rawWrites(text, clean)) {
        if (RAW_ALLOWED[key]) raw.set(key, (raw.get(key) ?? 0) + 1);
        else offenders.push(`${key}:${f.line} ${f.via ?? 'the raw client'}: ${f.method} that may write`);
      }
    }
    // A new write outside the pipeline goes through `dbWrite(db, (w) => w.…)` (db/writes.ts).
    expect(offenders).toEqual([]);
    for (const [file, { count }] of Object.entries(READ_ONLY))
      expect([file, transactions.get(file) ?? 0]).toEqual([file, count]);
    for (const [file, { count }] of Object.entries(RAW_ALLOWED))
      expect([file, raw.get(file) ?? 0]).toEqual([file, count]);
    // A write that doesn't wait for a hold is listed, with its reason, like a direct one.
    const unlisted = [...noWait].filter(([file, count]) => count > 0 && !NO_WAIT[file]);
    expect(unlisted).toEqual([]);
    for (const [file, { count }] of Object.entries(NO_WAIT))
      expect([file, noWait.get(file) ?? 0]).toEqual([file, count]);
  }, 30_000);
});
