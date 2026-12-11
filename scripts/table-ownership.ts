/**
 * Biome checks imports of Drizzle tables. A literal table name in SQL bypasses those imports.
 * Catch direct SQL reads and writes too. The backup collector can still ask to_regclass whether an
 * old database has Finance, without reading that table.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const tables =
  /\b(?:from|join|update|into|truncate(?:\s+table)?|alter\s+table|drop\s+table|copy)\s+(?:only\s+)?(?:"?public"?\s*\.\s*)?"?(finance_\w+|mail_cursors|mail_trigger_items|helpdesk_cursors|helpdesk_items)\b/gi;

export function foreignTables(file: string, text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(tables)) {
    const table = match[1]?.toLowerCase();
    if (!table) continue;
    const owner = table.startsWith('finance_')
      ? 'finance'
      : table.startsWith('mail_')
        ? 'mail-triggers'
        : 'helpdesk-triggers';
    if (file.startsWith(`${owner}/`)) continue;
    const line = text.slice(0, match.index).split('\n').length;
    found.push(`${file}:${line} uses ${table} directly. Call an operation in ${owner}.`);
  }
  return found;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = join(import.meta.dirname, '../apps/server/src');
  const errors = readdirSync(root, { recursive: true, encoding: 'utf8' }).flatMap((file) => {
    const path = file.replaceAll('\\', '/');
    if (!/\.tsx?$/.test(path) || /\.test\.tsx?$|^(?:db|test)\/|(?:^|\/)testing(?:[./-])/.test(path))
      return [];
    return foreignTables(path, readFileSync(join(root, file), 'utf8'));
  });
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  }
}
