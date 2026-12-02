/**
 * A Hermes home's Finance mark in a backup file, both ways (`collect/memories.ts`, `restore/memories.ts`): a home packed
 * after Finance came on carries the mark even when the file's snapshot was taken before, and a restore of a home that
 * carries it has committed that Finance was here before the runner puts the home in place. Needs Postgres: the files,
 * the restores and Finance's switch are the server's jobs and rows, read from another connection than the job's.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scriptedHermesLauncher } from '@whombat/agent-runtime/testing/hermes';
import {
  api,
  type BackupFileView,
  type BackupRestoreView,
  type BackupUploadView,
  buildPath,
} from '@whombat/core';
import { HermesHomeService } from '@whombat/runner';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { financeModule } from '../db/schema/index';
import { hermesHome, useHermesHome } from '../hermes-home/service';
import { IDS, TEST_BURROW_ID } from '../seed/test-world';
import { downloadBackup, uploadBackup } from '../test/backups';
import { useTestServer } from '../test/harness';
import { sessionFor } from '../test/tokens';
import { readBackupBody } from './body';
import { backupsFor } from './service';

const t = useTestServer({ seed: true, app: true });
const PASSWORD = 'correct horse battery';
const hermesDir = mkdtempSync(join(tmpdir(), 'whombat-finance-homes-'));
afterAll(() => rmSync(hermesDir, { recursive: true, force: true }));
let cookie = '';
let fileBytes: Buffer = Buffer.alloc(0);

/** What happens on the runner's side: Finance comes on as a home is packed; a restore notes the switch as it begins. */
const runner = {
  financeOnAtPack: false,
  financeWhenPutBack: null as boolean | null,
};

const url = (path: string, params: Record<string, string>) => `/api/v1${buildPath(path, params)}`;

async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
  const res = await t.api.inject({
    method,
    url: path,
    headers: { cookie, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
  });
  return { status: res.statusCode, body: (res.body ? JSON.parse(res.body) : {}) as Record<string, unknown> };
}

/** Finance's switch as another connection sees it: what is committed. */
async function financeWasHere(): Promise<boolean> {
  const rows = await t.services.db
    .select()
    .from(financeModule)
    .where(eq(financeModule.burrowId, TEST_BURROW_ID));
  return rows.length > 0;
}

beforeAll(async () => {
  ({ cookie } = await sessionFor(t.services, IDS.mara));
  const hermes = new HermesHomeService({
    root: join(hermesDir, 'root'),
    bin: await scriptedHermesLauncher(hermesDir),
  });
  useHermesHome(t.services, {
    async handle(req) {
      if (req.method === 'home.exportBegin' && runner.financeOnAtPack)
        await t.services.db
          .insert(financeModule)
          .values({ burrowId: TEST_BURROW_ID, enabled: true, changedAt: new Date() })
          .onConflictDoNothing();
      if (req.method === 'home.importBegin') runner.financeWhenPutBack = await financeWasHere();
      return hermes.handle(req);
    },
  });
  await hermesHome(t.services).call('memory.write', { file: 'user', entries: ['We deploy on Tuesdays.'] });
  expect(await financeWasHere()).toBe(false);
});

describe('a Hermes home’s Finance mark in a backup file', () => {
  it('is on a home packed after Finance came on, though the file’s snapshot is older', async () => {
    runner.financeOnAtPack = true;
    const made = await call('POST', url(api.backups.create.path, { burrow: 'burrow-hq' }), {
      categories: ['memories'],
      password: PASSWORD,
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    await backupsFor(t.services).settle();
    runner.financeOnAtPack = false;
    const id = (made.body.file as BackupFileView).id;
    fileBytes = await downloadBackup(t.services, 'burrow-hq', cookie, id);
    const path = join(t.services.config.WHOMBAT_BACKUP_FILES_DIR as string, 'finance-homes.wbk');
    await writeFile(path, fileBytes);
    const homes: Record<string, unknown>[] = [];
    let manifest: Record<string, unknown> = {};
    await readBackupBody(path, PASSWORD, {
      manifest: (b) => {
        manifest = JSON.parse(b.toString('utf8'));
      },
      record: (kind, v) => {
        const line = v as Record<string, unknown>;
        if (kind.kind === 'records' && line.type === 'hermes_home') homes.push(line);
      },
    });
    expect(homes.length).toBeGreaterThan(0);
    for (const home of homes) expect(home.finance).toBe(true);
    expect(manifest.schemaVersion).toBe(9);
  });

  it('is committed as Finance having been here before the runner puts such a home back', async () => {
    await t.services.db.delete(financeModule).where(eq(financeModule.burrowId, TEST_BURROW_ID));
    const staged = await call('POST', url(api.backups.stage.path, { burrow: 'burrow-hq' }), {
      fileName: 'finance-homes.wbk',
      size: fileBytes.length,
    });
    expect(staged.status, JSON.stringify(staged.body)).toBe(201);
    const upload = staged.body.upload as BackupUploadView;
    await uploadBackup(t.services, 'burrow-hq', cookie, upload.id, fileBytes);
    const res = await call(
      'POST',
      url(api.backups.restore.path, { burrow: 'burrow-hq', stagedBackupId: upload.id }),
      { password: PASSWORD, categories: ['memories'], onDifferent: 'replace' },
    );
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await backupsFor(t.services).settle();
    const done = await call(
      'GET',
      url(api.backups.getRestore.path, {
        burrow: 'burrow-hq',
        restoreId: (res.body.restore as BackupRestoreView).id,
      }),
    );
    expect(done.body.restore, JSON.stringify(done.body)).toMatchObject({ status: 'done' });
    expect(runner.financeWhenPutBack).toBe(true);
    expect(await financeWasHere()).toBe(true);
  });
});
