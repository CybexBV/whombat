import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

interface Journal {
  entries: { idx: number; when: number; tag: string; breakpoints: boolean }[];
}

/**
 * Where the migrations live: `$WHOMBAT_APP_DIR/migrations` in a packaged release, else next to this file in a checkout.
 */
export function migrationsFolder(env: Record<string, string | undefined> = process.env): string {
  const app = env.WHOMBAT_APP_DIR?.trim();
  return app ? join(app, 'migrations') : resolve(import.meta.dirname, 'migrations');
}

export const MIGRATIONS_FOLDER = migrationsFolder();

/** The newest migration tag of this build: the schema version it expects. */
export function schemaVersion(folder: string = MIGRATIONS_FOLDER): string | null {
  try {
    const journal = JSON.parse(readFileSync(join(folder, 'meta', '_journal.json'), 'utf8')) as Journal;
    return journal.entries.at(-1)?.tag ?? null;
  } catch {
    return null;
  }
}
