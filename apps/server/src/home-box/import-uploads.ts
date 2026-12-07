/**
 * Zips of Home Assistant's configuration an owner uploaded for Bring in (`home-import` uploads, docs/decisions/home.md).
 * Each is a file of its own in `$WHOMBAT_HOME/home-box-imports/`, mode 0600, under Whombat's own id; it is kept until
 * Bring in reads it (once: whoever takes it deletes it) or half an hour passes, and none outlives a restart. Nothing of
 * it goes into the database or Whombat's backups' records.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { defaultWhombatHome } from '@whombat/agent-runtime/host';
import type { Services } from '../services';

/** The largest zip Whombat takes: a configuration folder with its database left out is far smaller. */
export const HOME_IMPORT_MAX_BYTES = 256 * 1024 * 1024;
/** How long an uploaded zip waits for Bring in. */
export const HOME_IMPORT_KEPT_MS = 30 * 60_000;
/** Zips kept at once; one more is refused until one is used or expires. */
export const HOME_IMPORTS_AT_ONCE = 4;

export class HomeImportUploads {
  private readonly kept = new Map<string, { path: string; until: number }>();
  private receiving = 0;

  constructor(
    readonly dir: string,
    private readonly clock: () => Date = () => new Date(),
  ) {
    // What an earlier run left is gone: an upload is never resumed.
    rmSync(dir, { recursive: true, force: true });
  }

  /** A new upload's id and file, or null when too many are kept or coming now. */
  begin(): { id: string; path: string } | null {
    this.sweep();
    if (this.kept.size + this.receiving >= HOME_IMPORTS_AT_ONCE) return null;
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.receiving += 1;
    const id = randomBytes(18).toString('base64url');
    return { id, path: join(this.dir, `${id}.zip`) };
  }

  /** The upload is all there: kept for Bring in. */
  finish(id: string, path: string): void {
    this.receiving = Math.max(0, this.receiving - 1);
    this.kept.set(id, { path, until: this.clock().getTime() + HOME_IMPORT_KEPT_MS });
  }

  /** The upload didn't finish: its file goes. */
  abandon(path: string): void {
    this.receiving = Math.max(0, this.receiving - 1);
    rmSync(path, { force: true });
  }

  /** The zip's file, taken out of the store: the caller deletes it once read. Null when there is none (or it expired). */
  take(id: string): string | null {
    this.sweep();
    const kept = this.kept.get(id);
    if (!kept) return null;
    this.kept.delete(id);
    return kept.path;
  }

  /** Deletes what waited too long. */
  sweep(): void {
    const now = this.clock().getTime();
    for (const [id, kept] of this.kept) {
      if (kept.until > now) continue;
      this.kept.delete(id);
      rmSync(kept.path, { force: true });
    }
  }

  /** Ids kept now (tests). */
  ids(): string[] {
    return [...this.kept.keys()];
  }

  /** Files in the folder now (tests). */
  files(): string[] {
    try {
      return readdirSync(this.dir);
    } catch {
      return [];
    }
  }
}

const stores = new WeakMap<Services, HomeImportUploads>();

/** This server's store of uploaded zips. */
export function homeImportUploads(services: Services): HomeImportUploads {
  let store = stores.get(services);
  if (!store) {
    const home = defaultWhombatHome({ WHOMBAT_HOME: services.config.WHOMBAT_HOME });
    store = new HomeImportUploads(join(home, 'home-box-imports'), services.clock);
    stores.set(services, store);
  }
  return store;
}
