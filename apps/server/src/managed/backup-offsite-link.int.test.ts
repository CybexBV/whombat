/**
 * Whombat Link as the copy somewhere else (link-per-account.md) against a fake backup service and manager: the owner's
 * choice turns Link Backup on for the account with the ticked terms and then makes the copy there, an older app can't
 * choose it, a box without Link Backup on offer is refused, and Turn off turns Link Backup off before the copy goes.
 * Needs Postgres: the session's person, the accepted op and the audit rows are the runtime's.
 */
import { LINK_BACKUP_MINOR } from '@whombat/protocol/session';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { IDS } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import type { BackupPort } from './backup';
import { useBoxBackup } from './box-backup';

const m = useManagedRuntime({ seed: true });

const SPACE = 'rest:https://api.example.com/v1/link-backup/r/lbr_0123456789abcdefghijklmnop/';
const OFFER = {
  currency: 'EUR',
  monthCents: 400,
  yearCents: 4000,
  boxesIncluded: 3,
  extraBoxMonthCents: 150,
  extraBoxYearCents: 1500,
  backupIncludedGb: 50,
  backupExtraBoxGb: 10,
  backupAvailable: true,
};

/** What the backup service was asked, and the copy it keeps. */
const none = () => ({
  kind: 'whombat.backup-offsite/1',
  configured: false,
  state: 'none',
  running: false,
  failedAttempts: 0,
  backupsInCopy: 0,
});
const calls: { method: string; path: string; body: unknown }[] = [];
let offsite: Record<string, unknown> = none();
const linkDoc = () => ({
  kind: 'whombat.backup-offsite/1',
  configured: true,
  state: 'ok',
  provider: 'link',
  display: 'Whombat Link',
  repository: SPACE,
  configuredAt: '2026-12-09T10:00:00Z',
  running: false,
  failedAttempts: 0,
  backupsInCopy: 0,
});
const fake: BackupPort = {
  async call(method, path, body) {
    calls.push({ method, path, body });
    if (path !== '/v1/offsite') return { status: 404, body: null };
    if (method === 'PUT') offsite = linkDoc();
    if (method === 'DELETE') offsite = none();
    return { status: 200, body: offsite };
  },
};
const status = () => ({
  kind: 'whombat.backup-status/1' as const,
  state: 'protected' as const,
  protected: true,
  destination: { configured: true, kind: 'local', display: 'This Whombat', appendOnly: 'unknown' as const },
  lastSuccess: null,
  lastFailure: null,
  lastAttemptOk: true,
  coverage: [],
  recoverability: { lastDrill: null },
  kitGeneration: 1,
  running: null,
  updatedAt: '2026-12-09T09:00:00Z',
});

let owner: Awaited<ReturnType<typeof m.enroll>>;

beforeAll(async () => {
  m.runtime.dispatcher.backup = fake;
  useBoxBackup(m.t.services, { port: fake, status });
  owner = await m.enroll(IDS.mara);
});

afterEach(async () => {
  calls.length = 0;
  offsite = none();
  m.manager.linkBackupSets.length = 0;
  m.manager.setLink('on', { offer: OFFER });
  await m.runtime.link.refresh();
});

const linkOn = async (offer: Partial<typeof OFFER> = {}) => {
  m.manager.setLink('on', { label: 'quiet-otter-lamp', offer: { ...OFFER, ...offer } });
  await m.runtime.link.refresh();
};
const TERMS = { version: '2026-12-09' };

describe('Whombat Link as the copy somewhere else', () => {
  it('turns Link Backup on with the ticked terms, then makes the copy there', async () => {
    await linkOn();
    const c = await m.client(owner, { minor: LINK_BACKUP_MINOR });
    expect(await c.request('backup.offsite', {})).toMatchObject({
      t: 'result',
      output: { offsite: null, link: { available: true, on: false } },
    });
    const set = await c.request('backup.setOffsite', { provider: 'link', terms: TERMS });
    expect(set).toMatchObject({
      t: 'result',
      output: {
        offsite: {
          provider: 'link',
          display: 'Whombat Link',
          link: { readOnly: false, quotaBytes: 50_000_000_000 },
        },
        link: { on: true },
      },
    });
    expect(m.manager.linkBackupSets).toEqual([{ on: true, terms: TERMS }]);
    expect(calls).toContainEqual({ method: 'PUT', path: '/v1/offsite', body: { provider: 'link' } });
    // Turned on already (another box of the account did): no second switch, only the copy.
    calls.length = 0;
    m.manager.linkBackupSets.length = 0;
    await c.request('backup.setOffsite', { provider: 'link', terms: TERMS });
    expect(m.manager.linkBackupSets).toEqual([]);
    expect(calls).toContainEqual({ method: 'PUT', path: '/v1/offsite', body: { provider: 'link' } });
  });

  it('isn’t a choice for an older app, which doesn’t see a Link copy either', async () => {
    await linkOn();
    offsite = linkDoc();
    const c = await m.client(owner, { minor: LINK_BACKUP_MINOR - 1 });
    const read = await c.request('backup.offsite', {});
    expect(read).toMatchObject({ t: 'result', output: { offsite: null } });
    expect((read as { output: Record<string, unknown> }).output.link).toBeUndefined();
    expect(await c.request('backup.setOffsite', { provider: 'link', terms: TERMS })).toMatchObject({
      t: 'error',
    });
    expect(m.manager.linkBackupSets).toEqual([]);
  });

  it('is refused while Whombat Link offers no Link Backup', async () => {
    await linkOn({ backupAvailable: false });
    const c = await m.client(owner, { minor: LINK_BACKUP_MINOR });
    expect(await c.request('backup.setOffsite', { provider: 'link', terms: TERMS })).toMatchObject({
      t: 'error',
      details: { code: 'backup_offsite_failed', step: 'link' },
    });
    expect(m.manager.linkBackupSets).toEqual([]);
    expect(calls.filter((x) => x.method === 'PUT')).toEqual([]);
  });

  it('turns Link Backup off when the owner turns the Link copy off', async () => {
    await linkOn();
    const c = await m.client(owner, { minor: LINK_BACKUP_MINOR });
    await c.request('backup.setOffsite', { provider: 'link', terms: TERMS });
    m.manager.linkBackupSets.length = 0;
    expect(await c.request('backup.removeOffsite', {})).toMatchObject({
      t: 'result',
      output: { offsite: null },
    });
    expect(m.manager.linkBackupSets).toEqual([{ on: false }]);
    expect(calls.map((x) => `${x.method} ${x.path}`)).toContain('DELETE /v1/offsite');
  });
});
