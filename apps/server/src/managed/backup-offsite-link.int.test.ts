/**
 * Whombat Link as the copy somewhere else (link-per-account.md) against a fake backup service and manager: the owner's
 * choice turns Link Backup on for the account with the ticked terms and then makes the copy there, an older app can't
 * choose it, a box without Link Backup on offer or whose Link doesn't run yet is refused, Turn off turns Link Backup off
 * before the copy goes (and the copy still goes once Link ended), and a box covered only by its own disk and Link says
 * when its backups fail or are late. Needs Postgres: the session's person, the accepted op and the audit rows are the
 * runtime's.
 */
import { type BackupServiceStatus, MANAGER_PATHS } from '@whombat/control-contracts/local';
import { LINK_BACKUP_MINOR } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { accounts } from '../db/schema/index';
import { boxBackupNeedsYou } from '../home/box-backup';
import { tServer } from '../i18n/catalog';
import { IDS } from '../seed/test-world';
import { useManagedRuntime } from '../test/managed';
import type { BackupPort } from './backup';
import { offsiteNow } from './backup-offsite';
import { useBoxBackup } from './box-backup';
import { managerRefusal } from './testing';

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
/** The service's refusal of the next PUT, when a test sets one. */
let refuseSet: { status: number; body: unknown } | null = null;
const fake: BackupPort = {
  async call(method, path, body) {
    calls.push({ method, path, body });
    if (path !== '/v1/offsite') return { status: 404, body: null };
    if (method === 'PUT' && refuseSet) return refuseSet;
    if (method === 'PUT') offsite = linkDoc();
    if (method === 'DELETE') offsite = none();
    return { status: 200, body: offsite };
  },
};
/** The backups' state the service reports: on the box's own disk; `backups` changes it for a test. */
const protectedHere = (): BackupServiceStatus => ({
  kind: 'whombat.backup-status/1',
  state: 'protected',
  protected: true,
  destination: { configured: true, kind: 'local', display: 'This Whombat', appendOnly: 'unknown' },
  lastSuccess: null,
  lastFailure: null,
  lastAttemptOk: true,
  coverage: [],
  recoverability: { lastDrill: null },
  kitGeneration: 1,
  running: null,
  updatedAt: '2026-12-09T09:00:00Z',
});
let backups = protectedHere();
const status = () => backups;

let owner: Awaited<ReturnType<typeof m.enroll>>;

beforeAll(async () => {
  m.runtime.dispatcher.backup = fake;
  useBoxBackup(m.t.services, { port: fake, status });
  owner = await m.enroll(IDS.mara);
});

afterEach(async () => {
  calls.length = 0;
  offsite = none();
  refuseSet = null;
  backups = protectedHere();
  m.manager.linkBackupSets.length = 0;
  m.manager.linkBackupFails = null;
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
    // On already, as far as this box heard (another box of the account turned it on, or it was turned off on the
    // account site an hour ago): the switch goes to control all the same, with the terms ticked here.
    calls.length = 0;
    m.manager.linkBackupSets.length = 0;
    await c.request('backup.setOffsite', { provider: 'link', terms: TERMS });
    expect(m.manager.linkBackupSets).toEqual([{ on: true, terms: TERMS }]);
    expect(calls).toContainEqual({ method: 'PUT', path: '/v1/offsite', body: { provider: 'link' } });
  });

  it('is a choice only once Link runs: not while it is still starting', async () => {
    m.manager.setLink('starting', { offer: OFFER });
    await m.runtime.link.refresh();
    const c = await m.client(owner, { minor: LINK_BACKUP_MINOR });
    expect(await c.request('backup.offsite', {})).toMatchObject({
      t: 'result',
      output: { link: { available: false } },
    });
    expect(await c.request('backup.setOffsite', { provider: 'link', terms: TERMS })).toMatchObject({
      t: 'error',
      details: { code: 'backup_offsite_failed', step: 'link' },
    });
    expect(m.manager.linkBackupSets).toEqual([]);
    m.manager.setLink('grace', { offer: OFFER });
    await m.runtime.link.refresh();
    expect(await c.request('backup.offsite', {})).toMatchObject({
      t: 'result',
      output: { link: { available: true } },
    });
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

  it('lets the assistant read a Link copy, but never turn Link Backup on for the owner', async () => {
    await linkOn();
    offsite = linkDoc();
    const [account] = await m.t.services.db.select().from(accounts).where(eq(accounts.id, owner.accountId));
    if (!account) throw new Error('no account');
    const run = m.runtime.dispatcher.runForAssistant.bind(m.runtime.dispatcher, account, IDS.dusty);
    expect(await run('backup.offsite', {})).toMatchObject({
      type: 'result',
      output: { offsite: { provider: 'link', display: 'Whombat Link' }, link: { available: true } },
    });
    // Even from the owner's press on its card: the terms are theirs to agree to, in the app.
    calls.length = 0;
    offsite = none();
    expect(
      await run('backup.setOffsite', { provider: 'link', terms: TERMS }, { typedByPerson: true }),
    ).toMatchObject({ type: 'error', code: 'forbidden' });
    expect(m.manager.linkBackupSets).toEqual([]);
    expect(calls.filter((x) => x.method === 'PUT')).toEqual([]);
  });

  it('says in the person’s words that a restore waiting for its answers comes first', async () => {
    await linkOn();
    refuseSet = {
      status: 409,
      body: { error: { code: 'restoring', message: 'a restore waits for its answers' } },
    };
    const c = await m.client(owner, { minor: LINK_BACKUP_MINOR });
    const restoring = {
      t: 'error',
      message: tServer('en', 'managed.offsite.restoring'),
      details: { code: 'backup_offsite_failed' },
    };
    expect(await c.request('backup.setOffsite', { provider: 'link', terms: TERMS })).toMatchObject(restoring);
    // Known here (the restore's marker): refused before Link Backup goes on for the whole account.
    refuseSet = null;
    m.manager.linkBackupSets.length = 0;
    calls.length = 0;
    m.t.services.maintenance.quarantined = true;
    try {
      expect(await c.request('backup.setOffsite', { provider: 'link', terms: TERMS })).toMatchObject(
        restoring,
      );
    } finally {
      m.t.services.maintenance.quarantined = false;
    }
    expect(m.manager.linkBackupSets).toEqual([]);
    expect(calls.filter((x) => x.method === 'PUT')).toEqual([]);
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

  it('only stops a read-only Link copy here, without turning Link Backup off for the account', async () => {
    await linkOn();
    const c = await m.client(owner, { minor: LINK_BACKUP_MINOR });
    await c.request('backup.setOffsite', { provider: 'link', terms: TERMS });
    // Turned off on the account site: the box hears it read-only.
    await m.manager.linkBackupSet({ on: false });
    await m.runtime.link.refresh();
    m.manager.linkBackupSets.length = 0;
    calls.length = 0;
    expect(await c.request('backup.removeOffsite', {})).toMatchObject({
      t: 'result',
      output: { offsite: null },
    });
    expect(m.manager.linkBackupSets).toEqual([]);
    expect(calls.map((x) => `${x.method} ${x.path}`)).toContain('DELETE /v1/offsite');
  });

  it('takes the Link copy away after Link ended, when control says this box has no Link any more', async () => {
    await linkOn();
    const c = await m.client(owner, { minor: LINK_BACKUP_MINOR });
    await c.request('backup.setOffsite', { provider: 'link', terms: TERMS });
    // The manager passes control's refusal on, its codes first, as the real one answers it.
    const refused = (message: string) => managerRefusal(MANAGER_PATHS.linkBackupSet, message);
    m.manager.linkBackupFails = refused('conflict link_off: control refused link.backup.set: HTTP 409');
    calls.length = 0;
    expect(await c.request('backup.removeOffsite', {})).toMatchObject({
      t: 'result',
      output: { offsite: null },
    });
    expect(calls.map((x) => `${x.method} ${x.path}`)).toContain('DELETE /v1/offsite');
    // Any other refusal keeps the copy: Link Backup may still be on for the account.
    m.manager.linkBackupFails = null;
    await c.request('backup.setOffsite', { provider: 'link', terms: TERMS });
    m.manager.linkBackupFails = refused('rate_limited: control refused link.backup.set: link_off later');
    calls.length = 0;
    expect(await c.request('backup.removeOffsite', {})).toMatchObject({ t: 'error' });
    expect(calls.map((x) => `${x.method} ${x.path}`)).not.toContain('DELETE /v1/offsite');
  });

  it('says when backups on the box’s own disk fail or are late while Link keeps the copy', async () => {
    await linkOn();
    offsite = linkDoc();
    await offsiteNow(m.t.services, { fresh: true });
    const inbox = async () =>
      boxBackupNeedsYou({
        db: m.t.services.db,
        burrowId: 'b',
        personId: IDS.mara,
        now: new Date(),
        services: m.t.services,
      });
    const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString();
    backups = {
      ...protectedHere(),
      state: 'failing',
      protected: false,
      lastSuccess: { at: '2026-12-08T03:00:00Z' } as never,
      lastFailure: { at: hourAgo, stage: 'upload', reason: 'The disk is full.' } as never,
      lastAttemptOk: false,
      updatedAt: hourAgo,
    };
    expect(await inbox()).toEqual([
      expect.objectContaining({ ref: { kind: 'backup', id: 'late:2026-12-08T03:00:00Z' }, severity: 'bad' }),
    ]);
    backups = { ...protectedHere(), state: 'stale', lastSuccess: { at: '2026-12-07T03:00:00Z' } as never };
    expect(await inbox()).toEqual([
      expect.objectContaining({ ref: { kind: 'backup', id: 'late:2026-12-07T03:00:00Z' }, severity: 'warn' }),
    ]);
  });
});
