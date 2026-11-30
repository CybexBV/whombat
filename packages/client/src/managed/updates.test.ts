import { describe, expect, it } from 'vitest';
import { OperationError } from '../session/managed-ops';
import { backupErrorText, destinationInput, emptyBackupForm } from './backup-setup';
import { buildNumberOfVersion } from './build';
import { accountsText } from './status-copy';
import {
  askFirstView,
  backupBlocksText,
  followUpdate,
  hasUpdateCheck,
  hasUpdateWindow,
  installsAtText,
  onSessionReopen,
  sinceText,
  type UpdateStatus,
  updateCheckNotice,
  updatePollMs,
  updateProgressView,
  updateReady,
  updateStep,
  updateText,
  updateView,
  updateWindowView,
  WHATS_NEW_NO_UPDATE,
  whatsNewNotice,
  whatsNewPollMs,
  whatsNewSeenKey,
  whatsNewTold,
} from './updates';

const NOW = new Date('2026-09-29T12:00:00Z');
const base: UpdateStatus = {
  state: 'Healthy',
  current: 'pve-20260928.6',
  candidate: null,
  lastCheckedAt: '2026-09-29T11:55:00Z',
  deferredReason: null,
  failure: null,
};
const protectedBackup = { state: 'protected' } as const;
const view = (update: UpdateStatus, backup: { state: string } = protectedBackup) =>
  updateView({ update, backup: backup as never }, { now: NOW, timeZone: 'UTC' });

describe('build numbers from the version (AP-259)', () => {
  it('major × 1e6 + minor × 1e3 + patch; not X.Y.Z is 0', () => {
    expect(buildNumberOfVersion('0.12.0')).toBe(12000);
    expect(buildNumberOfVersion('0.11.1')).toBe(11001);
    expect(buildNumberOfVersion('1.2.3')).toBe(1002003);
    expect(buildNumberOfVersion('0.12.0-rc.1')).toBe(12000);
    expect(buildNumberOfVersion('dev')).toBe(0);
    expect(buildNumberOfVersion('0.1000.0')).toBe(0);
  });
});

describe('This Whombat · UPDATES (AP-258)', () => {
  it('up to date, with the last update', () => {
    const v = view({
      ...base,
      lastUpdate: { release: 'pve-20260928.6', from: 'pve-20260928.4', at: '2026-09-28T18:10:00Z' },
    });
    expect(v.rows).toEqual([
      { dot: 'ok', title: 'Up to date', meta: 'Software pve-20260928.6' },
      { dot: 'ok', title: 'Updated to pve-20260928.6 on 28 September 2026', lastUpdate: true },
    ]);
    expect(v.summaryOf).toBe('pve-20260928.6');
    expect(v.pollMs).toBeNull();
  });

  it('waiting for work to finish: what runs and since when; asked again every 15 s', () => {
    const v = view({
      ...base,
      state: 'WaitingForSafeBoundary',
      candidate: 'pve-20260929.1',
      deferredReason: 'task_running',
      waiting: { reason: 'boundary', since: '2026-09-29T11:02:00Z', blockers: [{ kind: 'run', count: 2 }] },
    });
    expect(v.rows[1]).toEqual({
      dot: 'warn',
      title: 'It waits for work in progress to finish.',
      meta: '2 runs in progress · Waiting since 11:02',
    });
    expect(v.pollMs).toBe(15_000);
  });

  it('waiting for a backup without a destination: the way to set one up', () => {
    const update: UpdateStatus = {
      ...base,
      state: 'Staged',
      candidate: 'pve-20260930.1',
      waiting: {
        reason: 'checkpoint',
        since: '2026-09-27T08:00:00Z',
        blockers: [{ kind: 'no_destination', count: 1 }],
      },
    };
    const waiting = view(update, { state: 'unprotected' });
    expect(waiting.rows[1]).toEqual({
      dot: 'warn',
      title:
        'It needs a backup destination first: it changes the database in a way that can’t be undone. Set one up and it goes ahead.',
      meta: 'Waiting since 27 September',
      action: 'backup',
    });
    expect(waiting.pollMs).toBe(5_000);
  });

  it('a failed update: why, in plain words, and that nothing changed', () => {
    const v = view({
      ...base,
      state: 'Failed',
      current: 'pve-20260928.4',
      candidate: 'pve-20260928.5',
      failure: 'schema_incompatible',
      failureDetail: {
        stage: 'Staged',
        code: 'schema_incompatible',
        reasons: ['candidate_cannot_read_schema'],
        release: 'pve-20260928.5',
        schema: { database: 48, target: null, candidateWrites: 49, candidateReads: { min: 49, max: 49 } },
        failedChecks: [],
        at: 1790000000,
      },
    });
    expect(v.rows[0]).toEqual({
      dot: 'bad',
      title: 'The last update didn’t work · still on the previous version',
      meta: 'pve-20260928.5 couldn’t start on this Whombat’s database: it reads schema 49 only and the database is at 48. Nothing was changed. Your Whombat is still on pve-20260928.4.',
    });
  });

  it('a failed update from a runtime without the detail still says nothing changed', () => {
    expect(view({ ...base, state: 'Failed', failure: 'health_check_failed' }).rows[0]?.meta).toBe(
      'Your Whombat is still on pve-20260928.6. Nothing changed.',
    );
  });

  it('forward repair is worded, not shown as a failure', () => {
    const v = view({ ...base, state: 'ForwardRepairRequired', current: 'pve-20261001.1' });
    expect(v.rows[0]?.dot).toBe('warn');
    expect(v.rows[0]?.title).toBe('Updated · can’t go back to the previous version');
    expect(v.rows[0]?.meta).toContain('installs a fixed version as soon as there is one');
  });

  it('asks again while an update moves; not when settled', () => {
    expect(updatePollMs({ ...base, state: 'Downloading' })).toBe(5_000);
    expect(updatePollMs({ ...base, state: 'Verifying' })).toBe(5_000);
    expect(updatePollMs({ ...base, state: 'Failed' })).toBeNull();
    expect(updatePollMs(null)).toBeNull();
  });

  it('since: a time today, a date before', () => {
    expect(sinceText('2026-09-29T08:05:00Z', NOW, 'UTC')).toBe('08:05');
    expect(sinceText('2026-09-20T08:05:00Z', NOW, 'UTC')).toBe('20 September');
  });

  it('what a missing destination blocks', () => {
    expect(backupBlocksText({ backup: { state: 'unprotected' } as never })).toBe(
      'Updates that change the database in a breaking way wait until a backup exists.',
    );
    expect(backupBlocksText({ backup: { state: 'protected' } as never })).toBeNull();
  });
});

describe('backup destinations (AP-260)', () => {
  it('an S3 bucket: endpoint, bucket and folder make the repository; the keys travel beside it', () => {
    const r = destinationInput({
      ...emptyBackupForm('s3'),
      s3Endpoint: 's3.eu-central-1.amazonaws.com/',
      s3Bucket: 'burrow-backups',
      s3Folder: '/whombat/',
      s3AccessKeyId: ' AKIA123 ',
      s3SecretAccessKey: 'secret/key',
      s3Region: 'eu-central-1',
    });
    expect(r).toEqual({
      ok: true,
      input: {
        repository: 's3:https://s3.eu-central-1.amazonaws.com/burrow-backups/whombat',
        s3AccessKeyId: 'AKIA123',
        s3SecretAccessKey: 'secret/key',
        s3Region: 'eu-central-1',
        allowInit: true,
      },
    });
    expect(
      destinationInput({ ...emptyBackupForm('s3'), s3Endpoint: 'https://u:p@s3.example.com' }),
    ).toMatchObject({
      ok: false,
      field: 's3Endpoint',
    });
    expect(
      destinationInput({ ...emptyBackupForm('s3'), s3Endpoint: 'https://minio.local:9000', s3Bucket: 'b1' }),
    ).toMatchObject({ ok: false, field: 's3AccessKeyId' });
  });

  it('SFTP: restic’s spelling with and without a port; the user and a pinned host key beside it', () => {
    const form = {
      ...emptyBackupForm('sftp'),
      sftpHost: 'nas.local',
      sftpPath: '/srv/whombat',
      sftpUser: 'whombat',
    };
    expect(destinationInput(form)).toEqual({
      ok: true,
      input: { repository: 'sftp:nas.local:/srv/whombat', sftpUser: 'whombat', allowInit: true },
    });
    expect(
      destinationInput({
        ...form,
        sftpPort: '2222',
        sftpHostKey: 'nas.local ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOnasHostKey0123456789',
        adoptPassword: 'rp-123',
      }),
    ).toEqual({
      ok: true,
      input: {
        repository: 'sftp://nas.local:2222//srv/whombat',
        sftpUser: 'whombat',
        sftpHostKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOnasHostKey0123456789',
        adoptPassword: 'rp-123',
      },
    });
    // Port 22 is SSH's own: the short form.
    expect(destinationInput({ ...form, sftpPort: '22' })).toMatchObject({
      ok: true,
      input: { repository: 'sftp:nas.local:/srv/whombat' },
    });
    expect(destinationInput({ ...form, sftpPath: 'srv/whombat' })).toMatchObject({
      ok: false,
      field: 'sftpPath',
    });
    expect(destinationInput({ ...form, sftpHost: 'me@nas' })).toMatchObject({ ok: false, field: 'sftpHost' });
    expect(destinationInput({ ...form, sftpHostKey: 'not a key' })).toMatchObject({
      ok: false,
      field: 'sftpHostKey',
    });
    expect(destinationInput({ ...form, sftpPort: '70000' })).toMatchObject({ ok: false, field: 'sftpPort' });
  });

  it('a REST server as typed, never with credentials in it; a disk is disk:', () => {
    expect(
      destinationInput({
        ...emptyBackupForm('rest'),
        restRepository: 'rest:https://backup.example.com/whombat/',
        restUser: 'wb',
        restPassword: 'pw',
      }),
    ).toEqual({
      ok: true,
      input: {
        repository: 'rest:https://backup.example.com/whombat/',
        restUser: 'wb',
        restPassword: 'pw',
        allowInit: true,
      },
    });
    expect(
      destinationInput({
        ...emptyBackupForm('rest'),
        restRepository: 'rest:https://u:p@backup.example.com/',
      }),
    ).toMatchObject({ ok: false, error: 'Leave passwords out of the address; use the fields below it.' });
    expect(destinationInput(emptyBackupForm('disk'))).toEqual({
      ok: true,
      input: { repository: 'disk:', allowInit: true },
    });
  });
});

describe('a destination that fails says why, in the service’s words (BK-21, AP-260)', () => {
  it('shows the sentence for a failed destination or refused input, the app’s words otherwise', () => {
    const refused = new OperationError(
      'backup.configureDestination',
      409,
      'backup_destination_failed',
      'The host key doesn’t match: compare the fingerprints (possible interception).',
    );
    expect(backupErrorText(refused)).toBe(
      'The host key doesn’t match: compare the fingerprints (possible interception).',
    );
    expect(
      backupErrorText(
        new OperationError(
          'backup.configureDestination',
          400,
          'bad_request',
          'repository: not a restic repository',
        ),
      ),
    ).toBe('repository: not a restic repository');
    expect(backupErrorText(new OperationError('backup.runNow', 409, 'backup_busy', 'x'))).toBe(
      'A backup is running already.',
    );
    expect(
      backupErrorText(
        new OperationError('backup.configureDestination', 409, 'backup_destination_failed', 'Failed.'),
      ),
    ).toBe(accountsText('en').errors.backup_destination_failed);
    expect(backupErrorText(new Error('offline'))).toBe('That didn’t work. Try again.');
  });

  it('a disk is prepared when empty (allowInit), unless joining a replaced Whombat’s backups', () => {
    expect(destinationInput(emptyBackupForm('disk'))).toEqual({
      ok: true,
      input: { repository: 'disk:', allowInit: true },
    });
    expect(destinationInput({ ...emptyBackupForm('disk'), adoptPassword: 'rp-1' })).toEqual({
      ok: true,
      input: { repository: 'disk:', adoptPassword: 'rp-1' },
    });
  });
});

describe('Ask before updating (Whombat ask-before-updating.md ABU-01, ABU-03)', () => {
  it('an update waiting for the owner is ready, with its version and Update now', () => {
    const v = view({
      ...base,
      state: 'WaitingForSafeBoundary',
      candidate: 'pve-20261116.1',
      askFirst: true,
      waiting: { reason: 'owner', since: '2026-09-29T11:02:00Z', blockers: [] },
    });
    expect(v.rows[0]).toMatchObject({ dot: 'warn', title: 'Update ready' });
    expect(v.rows[1]).toMatchObject({ dot: 'warn', action: 'install', release: 'pve-20261116.1' });
    expect(v.rows[1]?.meta).toContain('pve-20261116.1');
    expect(v.pollMs).toBe(15_000);
  });

  it('updateReady names the release waiting for the owner, and nothing else', () => {
    const owner = { reason: 'owner' as const, since: '2026-09-29T11:02:00Z', blockers: [] };
    const waiting = {
      ...base,
      state: 'WaitingForSafeBoundary',
      candidate: 'pve-20261116.1',
      askFirst: true,
      waiting: owner,
    } as UpdateStatus;
    expect(updateReady({ update: waiting })).toBe('pve-20261116.1');
    expect(updateReady({ update: { ...waiting, paused: true } })).toBeNull();
    expect(updateReady({ update: { ...waiting, waiting: { ...owner, reason: 'boundary' } } })).toBeNull();
    expect(updateReady({ update: base })).toBeNull();
    expect(updateReady(null)).toBeNull();
  });

  it('the switch shows only where the box’s manager keeps it', () => {
    expect(askFirstView({ update: base })).toBeNull();
    expect(askFirstView({ update: null })).toBeNull();
    expect(askFirstView({ update: { ...base, askFirst: false } })).toMatchObject({ on: false });
    expect(askFirstView({ update: { ...base, askFirst: true } })).toMatchObject({ on: true });
  });
});

describe('When to update (Whombat update-window.md)', () => {
  const minor23 = { major: 5, minor: 23 };
  const hours = { anyTime: false, start: '22:00', end: '02:00', timeZone: 'Europe/Amsterdam' };

  it('shows only for a box at minor 23 whose manager keeps hours', () => {
    const withWindow = { update: { ...base, window: hours } };
    expect(hasUpdateWindow(minor23, withWindow)).toBe(true);
    expect(hasUpdateWindow({ major: 5, minor: 22 }, withWindow)).toBe(false);
    expect(hasUpdateWindow(minor23, { update: base })).toBe(false);
    expect(updateWindowView({ update: base }, minor23)).toBeNull();
  });

  it('says any time, or the hours, and names the zone only when it isn’t the device’s', () => {
    const anyTime = updateWindowView({ update: { ...base, window: { ...hours, anyTime: true } } }, minor23, {
      deviceTimeZone: 'Europe/Amsterdam',
    });
    expect(anyTime).toMatchObject({
      anyTime: true,
      start: '22:00',
      end: '02:00',
      value: 'Any time',
      zone: null,
    });
    const set = updateWindowView({ update: { ...base, window: hours } }, minor23, {
      deviceTimeZone: 'Europe/Amsterdam',
    });
    expect(set?.value).toContain('22:00');
    expect(set?.value).toContain('02:00');
    expect(set?.zone).toBeNull();
    const away = updateWindowView({ update: { ...base, window: hours } }, minor23, {
      deviceTimeZone: 'America/New_York',
    });
    expect(away?.zone).toContain('Amsterdam');
    const nl = updateWindowView({ update: { ...base, window: hours } }, minor23, {
      deviceTimeZone: 'America/New_York',
      locale: 'nl',
    });
    expect(nl?.value).toContain('Tussen');
    expect(nl?.zone).toContain('Amsterdam');
  });

  it('says when an update waiting for the hours installs, on the Whombat’s clock', () => {
    const zone = { timeZone: 'Europe/Amsterdam' };
    // 29 September: Amsterdam is UTC+2.
    expect(installsAtText('2026-09-29T20:00:00Z', { now: NOW, ...zone })).toMatch(/tonight.*22:00/);
    expect(installsAtText('2026-09-30T01:00:00Z', { now: NOW, ...zone })).toMatch(/tonight.*03:00/);
    expect(installsAtText('2026-09-29T14:00:00Z', { now: NOW, ...zone })).toMatch(/today.*16:00/);
    expect(installsAtText('2026-09-30T08:00:00Z', { now: NOW, ...zone })).toMatch(/tomorrow.*10:00/);
    expect(installsAtText('2026-10-02T01:00:00Z', { now: NOW, ...zone })).toMatch(/2 October.*03:00/);
    expect(installsAtText('2026-09-30T01:00:00Z', { now: NOW, ...zone, locale: 'nl' })).toMatch(
      /vannacht.*03:00/,
    );
  });

  it('an update waiting for the hours says when, with its version and Update now', () => {
    const v = view({
      ...base,
      state: 'Staged',
      candidate: 'pve-20261129.1',
      window: hours,
      waiting: {
        reason: 'window',
        since: '2026-09-29T11:02:00Z',
        blockers: [],
        until: '2026-09-29T20:00:00Z',
      },
    });
    expect(v.rows[1]).toMatchObject({ dot: 'warn', action: 'install', release: 'pve-20261129.1' });
    expect(v.rows[1]?.title).toMatch(/tonight.*22:00/);
    expect(v.rows[1]?.meta).toContain('pve-20261129.1');
  });

  it('an update waiting for its rollout to start says when, without Update now', () => {
    const v = view({
      ...base,
      state: 'Staged',
      candidate: 'pve-20261129.1',
      window: hours,
      waiting: {
        reason: 'window',
        since: '2026-09-29T11:02:00Z',
        blockers: [],
        until: '2026-09-29T20:00:00Z',
        rollout: true,
      },
    });
    expect(v.rows[1]).toMatchObject({ dot: 'warn' });
    expect(v.rows[1]?.title).toMatch(/tonight.*22:00/);
    expect(v.rows[1]).not.toHaveProperty('action');
  });

  it('the saved hours are told back', () => {
    const w = updateText();
    expect(w.windowSaved({ anyTime: false, start: '03:00', end: '06:00' })).toContain('03:00');
    expect(updateText('nl').windowSaved({ anyTime: false, start: '03:00', end: '06:00' })).toContain('06:00');
  });
});

describe('Paused update channel', () => {
  it('shows a calm paused row when healthy and keeps the last update row', () => {
    const v = view({
      ...base,
      paused: true,
      lastUpdate: { release: 'pve-20260928.6', from: 'pve-20260928.4', at: '2026-09-28T18:10:00Z' },
    });
    expect(v.rows).toEqual([
      { dot: 'mut', title: 'Updates are paused for now.', meta: 'Software pve-20260928.6' },
      { dot: 'ok', title: 'Updated to pve-20260928.6 on 28 September 2026', lastUpdate: true },
    ]);
    expect(v.pollMs).toBeNull();
  });

  it('replaces a held pre-activation state calmly without an install action or polling', () => {
    const v = view({
      ...base,
      state: 'WaitingForSafeBoundary',
      candidate: 'pve-20261116.1',
      paused: true,
      waiting: { reason: 'hold', since: '2026-09-29T11:02:00Z', blockers: [] },
    });
    expect(v.rows).toEqual([
      { dot: 'mut', title: 'Updates are paused for now.', meta: 'Software pve-20260928.6' },
    ]);
    expect(v.pollMs).toBeNull();
  });

  it('keeps an activation in progress visible and polling while paused', () => {
    const v = view({ ...base, state: 'Verifying', candidate: 'pve-20261116.1', paused: true });
    expect(v.rows[0]).toMatchObject({ dot: 'mut', title: 'Checking the update' });
    expect(v.pollMs).toBe(5_000);
  });

  it('keeps a rollback or failure row and notes that updates are paused', () => {
    const v = view({ ...base, state: 'RolledBack', failure: 'health_check_failed', paused: true });
    expect(v.rows[0]?.dot).toBe('bad');
    expect(v.rows[1]).toEqual({ dot: 'mut', title: 'Updates are paused for now.' });
    expect(v.pollMs).toBeNull();
  });
});

describe('Check for updates (check-for-updates.md)', () => {
  it('is offered by a box at session minor 13 or later', () => {
    expect(hasUpdateCheck({ major: 5, minor: 12 })).toBe(false);
    expect(hasUpdateCheck({ major: 5, minor: 13 })).toBe(true);
    expect(hasUpdateCheck(null)).toBe(false);
  });

  it('says what came of it; a version found waits for the owner’s yes where they asked for that', () => {
    expect(updateCheckNotice('upToDate', false)).toMatch(/up to date/);
    expect(updateCheckNotice('found', false)).toMatch(/on its way/);
    expect(updateCheckNotice('found', true)).toMatch(/your yes/);
    expect(updateCheckNotice('nothingNewer', undefined)).toMatch(/already on its way/);
    expect(updateCheckNotice('refused', undefined)).toMatch(/won’t install/);
  });
});

describe('the one-time “Whombat updated” notice', () => {
  const updated = (release: string, state: UpdateStatus['state'] = 'Healthy', at = NOW.toISOString()) => ({
    update: {
      ...base,
      state,
      current: release,
      lastUpdate: { release, from: 'pve-20260927.1', at },
    },
  });

  it('shows once the last update differs from the release this device saw', () => {
    expect(whatsNewNotice(updated('pve-20260928.6'), 'pve-20260927.1')).toMatchObject({
      action: 'show',
      release: 'pve-20260928.6',
    });
  });

  it('says nothing for the release already seen', () => {
    expect(whatsNewNotice(updated('pve-20260928.6'), 'pve-20260928.6').action).toBe('none');
  });

  it('only remembers on the first look, with nothing to compare with', () => {
    expect(whatsNewNotice(updated('pve-20260928.6'), null)).toMatchObject({
      action: 'remember',
      release: 'pve-20260928.6',
    });
    // No update yet: remembered as such, so the first update gets the notice.
    const none = whatsNewNotice({ update: base }, null);
    expect(none).toMatchObject({ action: 'remember', release: WHATS_NEW_NO_UPDATE });
    expect(whatsNewNotice(updated('pve-20260928.6'), none.value).action).toBe('show');
    expect(whatsNewNotice(updated('pve-20260928.6'), WHATS_NEW_NO_UPDATE).action).toBe('show');
  });

  it('says nothing without update facts or after an update that went wrong', () => {
    expect(whatsNewNotice(null, null).action).toBe('none');
    expect(whatsNewNotice({ update: null }, 'pve-20260927.1').action).toBe('none');
    expect(whatsNewNotice({ update: base }, 'pve-20260927.1').action).toBe('none');
    expect(whatsNewNotice(updated('pve-20260928.6', 'ForwardRepairRequired'), 'pve-20260927.1').action).toBe(
      'none',
    );
  });

  it('a first look while an update is being repaired remembers the last good update, so the repair tells nothing old', () => {
    const repair = updated('pve-20260928.6', 'ForwardRepairRequired');
    const first = whatsNewNotice(repair, null);
    expect(first).toMatchObject({ action: 'remember', release: 'pve-20260928.6' });
    // The repair is under way (or done without a new release): the same release is no news.
    expect(whatsNewNotice(updated('pve-20260928.6', 'Downloading'), first.value).action).toBe('none');
    expect(whatsNewNotice(updated('pve-20260928.6'), first.value).action).toBe('none');
    // What the repair installs is.
    expect(
      whatsNewNotice(updated('pve-20260929.1', 'Healthy', '2026-09-29T13:00:00Z'), first.value).action,
    ).toBe('show');
  });

  it('an update kept before it could be shown (`untold`) still shows, until it is marked told', () => {
    const shown = whatsNewNotice(updated('pve-20260928.6'), 'pve-20260927.1');
    expect(whatsNewNotice(updated('pve-20260928.6'), shown.untold)).toMatchObject({
      action: 'show',
      release: 'pve-20260928.6',
    });
    const told = whatsNewTold(shown.untold, 'pve-20260928.6');
    expect(told).not.toBeNull();
    expect(whatsNewNotice(updated('pve-20260928.6'), told).action).toBe('none');
    // Already told, or another release kept since: nothing to mark.
    expect(whatsNewTold(told, 'pve-20260928.6')).toBeNull();
    expect(whatsNewTold(shown.untold, 'pve-20260929.1')).toBeNull();
    expect(whatsNewTold(null, 'pve-20260928.6')).toBeNull();
  });

  it('asks again every few seconds only while an update is being installed', () => {
    expect(whatsNewPollMs({ update: { ...base, state: 'Verifying', candidate: 'pve-20260929.1' } })).toBe(
      5_000,
    );
    expect(whatsNewPollMs({ update: { ...base, state: 'Activating', candidate: 'pve-20260929.1' } })).toBe(
      5_000,
    );
    expect(whatsNewPollMs(updated('pve-20260928.6'))).toBe(false);
    // Waiting for the owner's yes can take days: not news yet, and no reason to ask.
    expect(
      whatsNewPollMs({
        update: {
          ...base,
          state: 'Staged',
          candidate: 'pve-20260929.1',
          waiting: { reason: 'owner', since: NOW.toISOString(), blockers: [] },
        },
      }),
    ).toBe(false);
    expect(whatsNewPollMs(null)).toBe(false);
  });

  it('keeps asking through the last checks of an update while updates are paused', () => {
    const paused = (state: UpdateStatus['state']) => ({
      update: { ...base, state, candidate: 'pve-20260929.1', paused: true },
    });
    expect(whatsNewPollMs(paused('Verifying'))).toBe(5_000);
    expect(whatsNewPollMs(paused('Activating'))).toBe(5_000);
    expect(whatsNewPollMs(paused('Downloading'))).toBe(false);
  });

  it('keeps the release with when it was installed, and never goes back to an older one', () => {
    const newer = updated('pve-20260928.6', 'Healthy', '2026-09-28T03:00:00Z');
    const older = updated('pve-20260927.1', 'Healthy', '2026-09-27T03:00:00Z');
    const kept = whatsNewNotice(newer, 'pve-20260927.1').value;
    expect(JSON.parse(kept)).toEqual({ release: 'pve-20260928.6', at: '2026-09-28T03:00:00Z' });
    // A page still holding the older answer says nothing and keeps nothing.
    expect(whatsNewNotice(older, kept).action).toBe('none');
    expect(whatsNewNotice(newer, kept).action).toBe('none');
    // A newer update after it shows.
    const next = updated('pve-20261001.2', 'Healthy', '2026-10-01T03:00:00Z');
    expect(whatsNewNotice(next, kept).action).toBe('show');
  });

  it('asks again soon after the box is back when a read failed', () => {
    expect(whatsNewPollMs(updated('pve-20260928.6'), { justBack: true, failed: true })).toBe(5_000);
    expect(whatsNewPollMs(updated('pve-20260928.6'), { justBack: false, failed: true })).toBe(false);
    expect(whatsNewPollMs(null, { justBack: true, failed: true })).toBe(5_000);
  });

  it('asks again for a short while after the box is back but hasn’t said how its updates stand', () => {
    expect(whatsNewPollMs({ update: null }, { justBack: true })).toBe(5_000);
    expect(whatsNewPollMs({ update: null }, { justBack: false })).toBe(false);
    expect(whatsNewPollMs({ update: null })).toBe(false);
    expect(whatsNewPollMs(updated('pve-20260928.6'), { justBack: true })).toBe(false);
  });

  it('runs something each time the box’s session opens again, not when it is open already', () => {
    let status = 'open';
    const listeners = new Set<(s: { status: string }) => void>();
    const session = {
      state: () => ({ status }),
      onState: (cb: (s: { status: string }) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    };
    const move = (next: string) => {
      status = next;
      for (const cb of [...listeners]) cb({ status });
    };
    let back = 0;
    const stop = onSessionReopen(session, () => back++);
    move('open');
    expect(back).toBe(0);
    move('connecting');
    move('open');
    expect(back).toBe(1);
    move('connecting');
    move('connecting');
    move('open');
    expect(back).toBe(2);
    stop();
    move('connecting');
    move('open');
    expect(back).toBe(2);
  });

  it('keeps one seen release per Whombat, in letters a secure store takes', () => {
    expect(whatsNewSeenKey('wb-abcd/efgh:1')).toBe('whombat.whatsNew.seen.wb-abcd_efgh_1');
  });
});

describe('an update’s progress', () => {
  const moving = (state: UpdateStatus['state'], more: Partial<UpdateStatus> = {}): UpdateStatus => ({
    ...base,
    state,
    candidate: 'pve-20260929.1',
    ...more,
  });

  it('names the step from the journal state', () => {
    expect(updateStep(moving('Assigned'))).toBe('download');
    expect(updateStep(moving('Downloading'))).toBe('download');
    expect(updateStep(moving('Verified'))).toBe('prepare');
    expect(updateStep(moving('WaitingForSafeBoundary'))).toBe('prepare');
    expect(updateStep(moving('Activating'))).toBe('install');
    expect(updateStep(moving('Verifying'))).toBe('check');
    expect(updateStep(base)).toBeNull();
    expect(updateStep(moving('Failed'))).toBeNull();
  });

  it('shows no progress while the update waits for something that can take long', () => {
    const since = '2026-09-29T11:00:00Z';
    expect(updateStep(moving('Staged', { waiting: { reason: 'owner', since, blockers: [] } }))).toBeNull();
    expect(updateStep(moving('Staged', { waiting: { reason: 'window', since, blockers: [] } }))).toBeNull();
    expect(updateStep(moving('Downloading', { paused: true }))).toBeNull();
    // Running work finishes by itself: still on its way.
    expect(
      updateStep(moving('WaitingForSafeBoundary', { waiting: { reason: 'boundary', since, blockers: [] } })),
    ).toBe('prepare');
    // Once installing, a pause doesn't stop it.
    expect(updateStep(moving('Activating', { paused: true }))).toBe('install');
  });

  it('follows one update through the restart to done', () => {
    let f = followUpdate(null, moving('Downloading'), true);
    expect(f).toEqual({ release: 'pve-20260929.1', step: 'download' });
    f = followUpdate(f, moving('Activating'), true);
    expect(f?.step).toBe('install');
    // The box goes away while it installs: that is the restart, the last status still says Activating.
    f = followUpdate(f, moving('Activating'), false);
    expect(f?.step).toBe('restart');
    f = followUpdate(f, moving('Verifying'), true);
    expect(f?.step).toBe('check');
    f = followUpdate(f, { ...base, current: 'pve-20260929.1' }, true);
    expect(f).toEqual({ release: 'pve-20260929.1', step: 'done' });
    // Done stays while the screen is open.
    expect(followUpdate(f, base, true)).toBe(f);
  });

  it('a blip while downloading says nothing; a failed update ends the progress', () => {
    const f = followUpdate(null, moving('Downloading'), true);
    expect(followUpdate(f, moving('Downloading'), false)).toBe(f);
    expect(followUpdate(f, moving('Failed'), true)).toBeNull();
    expect(followUpdate(null, base, true)).toBeNull();
  });

  it('an update that installed but needs a repair ends the progress, also after the restart', () => {
    let f = followUpdate(null, moving('Activating'), true);
    f = followUpdate(f, moving('Activating'), false);
    expect(f?.step).toBe('restart');
    expect(followUpdate(f, moving('ForwardRepairRequired'), true)).toBeNull();
  });

  it('back from the restart, it never steps back to installing, and waits while the box hasn’t said yet', () => {
    let f = followUpdate(null, moving('Activating'), true);
    f = followUpdate(f, moving('Activating'), false);
    // The session opens again before a new status came in: the one from before the restart.
    expect(followUpdate(f, moving('Activating'), true)).toBe(f);
    // A box just started has no update facts yet: still restarting.
    expect(followUpdate(f, null, true)).toBe(f);
  });

  it('the card says the step, the stepper and how far along it is, in Dutch too', () => {
    const v = updateProgressView({ release: 'r', step: 'install' });
    expect(v.steps.map((s) => s.state)).toEqual(['done', 'done', 'at', 'todo']);
    expect(v.stepLabel).toContain('3');
    expect(v.done).toBe(false);
    const restart = updateProgressView({ release: 'r', step: 'restart' }, 'nl');
    expect(restart.steps[2]?.state).toBe('at');
    expect(restart.title).not.toBe(updateProgressView({ release: 'r', step: 'restart' }).title);
    const done = updateProgressView({ release: 'r', step: 'done' });
    expect(done.steps.every((s) => s.state === 'done')).toBe(true);
    expect(done.done).toBe(true);
  });
});
