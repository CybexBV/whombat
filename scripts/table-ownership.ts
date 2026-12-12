/**
 * Biome checks imports of Drizzle tables. A literal table name in SQL bypasses those imports.
 * Catch direct SQL reads and writes too. The backup collector can still ask to_regclass whether an
 * old database has Finance, without reading that table.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { domainBoundaryViolations } from './domain-boundaries';

const tables =
  /(?:\b(?:from|join|update|into|truncate(?:\s+table)?|alter\s+table|drop\s+table|copy)\s+|,\s*)(?:only\s+)?(?:"?public"?\s*\.\s*)?"?(finance_\w+|mail_cursors|mail_trigger_items|helpdesk_cursors|helpdesk_items|projects|project_launches|t3_watches|councils|tracker_cursors|tracker_items|catalog_connections)\b/gi;

// A comma can also separate columns or function arguments. Accept it only within a list of tables.
const fromList =
  /\bfrom\s+(?:(?:only\s+)?["\w.]+(?:\s+(?:as\s+)?["\w]+)?\s*,\s*)*(?:only\s+)?["\w.]+(?:\s+(?:as\s+)?["\w]+)?\s*$/i;
const rootTables = new Map([
  ['projects', 'projects'],
  ['project_launches', 'projects'],
  ['t3_watches', 't3code'],
  ['councils', 'council'],
  ['tracker_cursors', 'trackers'],
  ['tracker_items', 'trackers'],
  ['catalog_connections', 'connections'],
]);

export function foreignTables(file: string, text: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(tables)) {
    const table = match[1]?.toLowerCase();
    if (!table) continue;
    const rootOwner = rootTables.get(table);
    if (rootOwner && file !== 'managed/root-socket.ts' && file !== 'managed/chat-root.ts') continue;
    if (match[0].startsWith(',') && !fromList.test(text.slice(0, match.index))) continue;
    const owner =
      rootOwner ??
      (table.startsWith('finance_')
        ? 'finance'
        : table.startsWith('mail_')
          ? 'mail-triggers'
          : 'helpdesk-triggers');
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
    const text = readFileSync(join(root, file), 'utf8');
    return [...foreignTables(path, text), ...domainBoundaryViolations(path, text)];
  });
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  }
}
