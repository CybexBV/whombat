/**
 * `DECISIONS.md` lists what is in force, one short row each (docs/decisions/docs.md): a row's decision, and its reason
 * where its table has one, is one plain sentence of at most `LIMIT` characters. The detail lives in the decision file
 * the row links. `pnpm lint` runs this and fails on a row that is longer.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LIMIT = 200;

export interface LongRow {
  line: number;
  ids: string;
  length: number;
}

/** The table rows whose decision or reason cell is longer than `limit` characters. */
export function longRows(text: string, limit = LIMIT): LongRow[] {
  const long: LongRow[] = [];
  text.split('\n').forEach((row, i) => {
    // A decision row starts with its ids, bold or not; the header (`| # |`) and the divider (`|---|`) don't.
    if (!/^\|\s*\**[A-Z]/.test(row)) return;
    const [ids = '', ...rest] = cells(row);
    const length = Math.max(0, ...rest.map((cell) => [...cell].length));
    if (length > limit) long.push({ line: i + 1, ids, length });
  });
  return long;
}

/**
 * A table row's cells, trimmed: split on the pipes that aren't escaped (`\|` is a pipe inside a cell). Markdown lets a
 * row leave out its closing pipe, so the text after the last pipe is a cell unless it is empty.
 */
function cells(row: string): string[] {
  const parts = row
    .split(/(?<!\\)\|/)
    .slice(1)
    .map((cell) => cell.trim());
  if (parts.at(-1) === '') parts.pop();
  return parts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(fileURLToPath(import.meta.url), '../../..');
  const long = longRows(readFileSync(join(root, 'DECISIONS.md'), 'utf8'));
  for (const r of long)
    console.error(
      `decision-rows: DECISIONS.md:${r.line} (${r.ids}) is ${r.length} characters, over ${LIMIT}`,
    );
  if (long.length) {
    console.error(
      'decision-rows: say what is in force in one short sentence and leave the detail to its decision file (docs/decisions/docs.md)',
    );
    process.exit(1);
  }
}
