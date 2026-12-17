/**
 * Files abandoned uploads leave beside the archive: the partial file of an upload whose reservation expired (or that
 * was stored, or is gone), with its resume record, and staged bytes a stop between staging and storing left behind;
 * and the accountant's ZIPs no review holds any more.
 * Never anything inside the archive's own folders: originals are never removed.
 */
import { lstat, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { financeUploads, sessionUploads } from '../../db/schema/index';
import { dbWrite } from '../../db/writes';
import type { Services } from '../../services';
import { accountantBatchRound } from '../accountant/batches';
import { readStuckAccountantFiles } from '../accountant/store';
import { financeArchive, financeDir } from '../archive';
import { FINANCE_UPLOAD_TTL_MS } from '../commands/documents';
import { loggedError } from '../log';

/** Staged bytes older than this were never stored: staging and storing take seconds. */
export const STAGED_MAX_AGE_MS = 6 * 3_600_000;

const UPLOAD_FILE = /^fup_[A-Za-z0-9_-]{1,40}$/;

/** Removes what abandoned uploads left; returns how many files went. */
export async function sweepFinanceUploads(
  services: Services,
  now: Date = services.clock(),
): Promise<{ partial: number; staged: number }> {
  const staged = await financeArchive(services).files.sweepStaging(STAGED_MAX_AGE_MS, now.getTime());
  // The accountant's ZIPs: reviews past their time go with their ZIP, and work a restart left is picked up again.
  try {
    await accountantBatchRound(services, now);
    await readStuckAccountantFiles(services, now);
  } catch (err) {
    services.log.warn({ err: loggedError(err) }, 'finance: the accountant’s documents round stopped');
  }
  const dir = join(financeDir(services.config), '.partial');
  const names = (await readdir(dir).catch(() => [] as string[])).filter((n) => UPLOAD_FILE.test(n));
  if (names.length === 0) return { partial: 0, staged };
  const rows = await services.db
    .select({ id: financeUploads.id, status: financeUploads.status, expiresAt: financeUploads.expiresAt })
    .from(financeUploads)
    .where(inArray(financeUploads.id, names));
  const byId = new Map(rows.map((r) => [r.id, r]));
  let partial = 0;
  for (const name of names) {
    const path = join(dir, name);
    const info = await lstat(path).catch(() => null);
    if (!info?.isFile()) continue;
    const row = byId.get(name);
    const gone = row
      ? row.status === 'stored' || row.expiresAt.getTime() < now.getTime()
      : now.getTime() - info.mtimeMs > FINANCE_UPLOAD_TTL_MS;
    if (!gone) continue;
    await rm(path, { force: true });
    await dbWrite(services.db, (w) => w.delete(sessionUploads).where(eq(sessionUploads.attachmentId, name)));
    partial++;
  }
  return { partial, staged };
}
