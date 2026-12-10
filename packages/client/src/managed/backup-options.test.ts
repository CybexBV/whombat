import {
  BACKUP_KEEP_90_DAYS,
  BACKUP_KEEP_YEAR,
  type BackupCheckpoint,
  type BackupServiceStatus,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  andList,
  backupGroups,
  backupHero,
  backupOptionsText,
  estimateBytes,
  keepChoice,
  keepSpan,
  linkBringBackDone,
  linkCopyRows,
  nextBackupAt,
  reloginNames,
  restoreSteps,
} from './index';

const cp = (over: Partial<BackupCheckpoint> & { createdAt: string; id: string }): BackupCheckpoint => ({
  seq: 1,
  snapshotId: 's',
  reason: 'scheduled',
  schemaVersion: 1,
  bytes: 3_600_000_000,
  bytesAdded: 41_000_000,
  applianceId: 'wb-home',
  own: true,
  check: null,
  ...over,
});

describe('backup options', () => {
  const now = new Date(2026, 10, 4, 17, 0);
  const list = {
    checkpoints: [
      cp({ id: 'a', createdAt: new Date(2026, 10, 4, 15, 0).toISOString() }),
      cp({ id: 'b', createdAt: new Date(2026, 10, 4, 3, 0).toISOString(), check: { at: 'x', ok: true } }),
      cp({
        id: 'c',
        createdAt: new Date(2026, 10, 3, 18, 45).toISOString(),
        reason: 'pre-migration',
        releaseId: 'candidate-0.198.3',
      }),
      cp({ id: 'd', createdAt: new Date(2026, 10, 3, 17, 52).toISOString(), bytesAdded: 3_600_000_000 }),
      cp({ id: 'e', createdAt: new Date(2026, 9, 25, 3, 0).toISOString(), own: false }),
    ],
    unauthentic: 0,
    local: null,
    space: { usedBytes: 6_200_000_000, freeBytes: 1_900_000_000_000 },
  };

  it('groups by day with why each backup exists', () => {
    const groups = backupGroups(list, BACKUP_KEEP_YEAR, { now });
    expect(groups.map((g) => g.key)).toEqual(['today', 'yesterday', 'later']);
    expect(groups[0]?.rows.map((r) => r.time)).toEqual(['15:00', '03:00']);
    expect(groups[0]?.rows[1]?.check).toBe('ok');
    expect(groups[1]?.rows.map((r) => r.label)).toEqual([
      'Before the update to 0.198.3',
      backupOptionsText('en').list.first,
    ]);
    expect(groups[0]?.rows[0]?.size).toMatch(/^\+41\sMB$/u);
    expect(groups[2]?.note).toContain('one a day for 2 weeks');
    expect(groups[2]?.note).toContain('one a week for 2 months');
  });

  it('the top card names the place, the next backup and how far back', () => {
    const hero = backupHero({
      status: null,
      policy: {
        v: 1,
        frequency: '6h',
        timeZone: 'UTC',
        keep: BACKUP_KEEP_YEAR,
        limitBytes: null,
        weeklyCheck: true,
      },
      list,
      placeName: 'BlackBox',
      now,
    });
    expect(hero.title).toBe(backupOptionsText('en').notYet);
    expect(hero.sub).toContain('On BlackBox');
    expect(hero.sub).toContain('25 October');
    expect(hero.chips.map((c) => c.text)).toContain('Every 6 hours');
    expect(hero.chips.map((c) => c.text)).toContain('Kept up to a year');
  });

  it('the top card says backups are failing, why and when the last one finished, never a calm “Backed up”', () => {
    const status = (over: Partial<BackupServiceStatus>): BackupServiceStatus =>
      ({
        kind: 'whombat.backup-status/1',
        state: 'protected',
        protected: true,
        destination: { configured: true, display: 'blackbox' },
        lastSuccess: { at: new Date(now.getTime() - 3 * 86_400_000).toISOString() },
        lastFailure: null,
        lastAttemptOk: true,
        coverage: [],
        recoverability: { lastDrill: null },
        kitGeneration: 2,
        running: null,
        updatedAt: now.toISOString(),
        ...over,
      }) as BackupServiceStatus;
    const hero = (s: BackupServiceStatus) =>
      backupHero({ status: s, policy: null, list, placeName: null, now });
    const calm = hero(status({}));
    expect(calm).toMatchObject({ tone: 'ok', problem: null });
    const failure = {
      id: 'f1',
      at: now.toISOString(),
      stage: 'upload' as const,
      reason: "The destination didn't answer",
    };
    const failing = hero(status({ state: 'failing', lastAttemptOk: false, lastFailure: failure }));
    expect(failing.title).toBe(backupOptionsText('en').failing);
    expect(failing.tone).toBe('bad');
    expect(failing.problem).toContain("The destination didn't answer.");
    // When, in `ago`'s words (it reads the real clock).
    expect(failing.problem).toMatch(/The last one finished .+\.$/);
    const never = hero(status({ state: 'failing', lastSuccess: null, lastFailure: failure }));
    expect(never.problem).toContain(backupOptionsText('en').noneFinished);
  });

  it('the next backup is on a slot in the person’s zone', () => {
    const at = nextBackupAt({ frequency: '6h', timeZone: 'UTC' }, new Date(Date.UTC(2026, 10, 4, 10, 7)));
    expect(at.toISOString()).toBe('2026-11-04T15:00:00.000Z');
    const night = nextBackupAt(
      { frequency: 'nightly', timeZone: 'UTC' },
      new Date(Date.UTC(2026, 10, 4, 10, 7)),
    );
    expect(night.toISOString()).toBe('2026-11-05T03:00:00.000Z');
  });

  it('keep words and choices', () => {
    expect(keepSpan(BACKUP_KEEP_YEAR)).toBe('up to a year');
    expect(keepSpan(BACKUP_KEEP_90_DAYS)).toBe('90 days');
    expect(keepChoice({ allDays: 3, dailyDays: 0, weeklyWeeks: 0, monthlyMonths: 0 })).toBe('custom');
  });

  it('estimates the space a policy takes', () => {
    const est = estimateBytes(list, BACKUP_KEEP_YEAR);
    expect(est).toBeGreaterThan(3_600_000_000);
    expect(
      estimateBytes({ ...list, checkpoints: list.checkpoints.slice(0, 1) }, BACKUP_KEEP_YEAR),
    ).toBeNull();
  });

  it('restore steps follow the stage', () => {
    expect(restoreSteps(null, false, 'BlackBox').map((s) => s.state)).toEqual([
      'done',
      'running',
      'queued',
      'queued',
    ]);
    const checking = {
      phase: 'checking' as const,
      stage: null,
      since: null,
      error: null,
      restored: null,
      oldApplianceId: null,
      relogin: [],
      servers: null,
      items: [],
    };
    expect(restoreSteps(checking, true, null).every((s) => s.state === 'done')).toBe(true);
  });

  it('names sign-ins plainly', () => {
    expect(andList(reloginNames(['acc/claude', 'acc/github', 'x/claude']))).toBe('Claude and GitHub');
  });
});

describe('bringing a Whombat back from Whombat Link', () => {
  const SPACE = 'lbr_abcdefghijklmnop0123456789';
  it('names each copy by its Whombat and its last copy, in both languages', () => {
    const copies = [
      { id: SPACE, name: 'Home', own: false, bytes: 12_300_000_000, lastCopyAt: '2026-12-08T03:00:00Z' },
      { id: 'lbr_zzzzzzzzzzzzzzzzzzzzzzzzzz', name: null, own: false, bytes: 0, lastCopyAt: null },
      { id: 'lbr_0123456789abcdefghijklmnop', name: null, own: true, bytes: null, lastCopyAt: null },
    ];
    const en = linkCopyRows(copies, 'en');
    expect(en.map((r) => r.id)).toEqual(copies.map((c) => c.id));
    expect(en[0]?.title).toContain('Home');
    expect(en[0]?.meta).toContain('December');
    expect(en[0]?.meta).toContain('GB');
    expect(en[1]?.title).not.toBe(en[2]?.title);
    const nl = linkCopyRows(copies, 'nl');
    expect(nl[0]?.meta).toContain('december');
    expect(nl[0]?.title).not.toBe(en[0]?.title);
  });

  it('a copy whose Whombat left the account says the day it is deleted', () => {
    const gone = {
      id: 'lbr_abcdefghijklmnop0123456789',
      name: 'Cabin',
      own: false,
      bytes: 4_000_000_000,
      lastCopyAt: '2026-12-01T03:00:00Z',
      deleteAt: '2027-01-09T12:00:00Z',
    };
    const [en] = linkCopyRows([gone], 'en');
    expect(en?.meta).toContain('9 January');
    expect(en?.meta).toContain('GB');
    expect(linkCopyRows([gone], 'nl')[0]?.meta).toContain('9 januari');
    expect(linkCopyRows([{ ...gone, deleteAt: undefined }], 'en')[0]?.meta).not.toContain('January');
  });

  it('says the copy carries on at Link only when Link Backup still writes there', () => {
    for (const locale of ['en', 'nl']) {
      expect(linkBringBackDone(false, locale)).toContain('Whombat Link');
      // A copy that only reads: the box backs up to its own disk, with no copy.
      expect(linkBringBackDone(true, locale)).not.toContain('Whombat Link');
      expect(linkBringBackDone(true, locale)).toBe(backupOptionsText(locale).bringBack.doneBackups(null));
    }
  });
});
