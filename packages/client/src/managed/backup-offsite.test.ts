import type { BackupOffsite } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { OperationError } from '../session/managed-ops';
import {
  OFFSITE_PRESETS,
  offsiteErrorText,
  offsiteFormFrom,
  offsiteInput,
  offsiteLine,
  offsiteLinkChoice,
  offsiteLinkInput,
  offsiteLinkUsage,
  offsiteText,
  offsiteView,
} from './backup-offsite';
import { backupHero } from './backup-options';

const hourAgo = () => new Date(Date.now() - 3_600_000).toISOString();

const copy = (over: Partial<BackupOffsite> = {}): BackupOffsite => ({
  provider: 'b2',
  display: 's3.eu-central-003.backblazeb2.com/my-backups/box',
  endpoint: 's3.eu-central-003.backblazeb2.com',
  bucket: 'my-backups',
  folder: 'box',
  region: null,
  state: 'ok',
  configuredAt: '2026-11-20T10:00:00Z',
  lastCopyAt: hourAgo(),
  newestInCopyAt: hourAgo(),
  newestBackupAt: hourAgo(),
  backupsInCopy: 12,
  failedAttempts: 0,
  lastFailure: null,
  nextTryAt: null,
  lastClearedAt: null,
  ...over,
});

describe('the copy’s line', () => {
  it('names the storage and when it last copied, and warns while it fails', () => {
    expect(offsiteLine(copy())).toMatchObject({ dot: 'ok' });
    expect(offsiteLine(copy()).text).toContain('Backblaze B2');
    expect(offsiteLine(copy({ state: 'first', lastCopyAt: null })).dot).toBe('mut');
    // Nothing at the main place yet: nothing to copy, said as such and never as a copy that worked.
    const empty = offsiteLine(copy({ state: 'first', lastCopyAt: null, newestBackupAt: null }));
    expect(empty.dot).toBe('mut');
    expect(empty.text).not.toBe(offsiteLine(copy({ state: 'first', lastCopyAt: null })).text);
    expect(offsiteLine(copy({ state: 'failing' })).dot).toBe('warn');
    // Any other S3 storage goes by its bucket's name.
    expect(offsiteLine(copy({ provider: 's3' })).text).toContain('my-backups');
    expect(offsiteLine(copy(), 'nl').text).toContain('Backblaze B2');
  });

  it('sits under the main place on the Backups card, and nowhere when there is no copy', () => {
    const hero = (offsite: BackupOffsite | null | undefined) =>
      backupHero({
        status: null,
        policy: null,
        list: null,
        placeName: 'nas-01',
        summary: { offsite },
      } as never);
    expect(hero(copy()).offsite?.dot).toBe('ok');
    // A copy at Link that only reads gets nothing new: amber on the card too, as in its section.
    const link = (readOnly: boolean) =>
      copy({
        provider: 'link',
        display: 'Whombat Link',
        endpoint: '',
        bucket: '',
        folder: '',
        link: { quotaBytes: 1, usedBytes: 1, readOnly, deleteAt: null },
      });
    expect(hero(link(true)).offsite?.dot).toBe('warn');
    expect(offsiteLine(link(true)).dot).toBe('warn');
    expect(hero(link(false)).offsite?.dot).toBe('ok');
    // On the card, a copy at Link carries its own rhythm and space, apart from the main place's chips; a read-only copy,
    // which gets nothing new, doesn't claim a rhythm. Its section has rows for both, so the section's line doesn't.
    const space = { quotaBytes: 50_000_000_000, usedBytes: 4_500_000_000, deleteAt: null };
    const atLink = copy({ provider: 'link', display: 'Whombat Link', link: { ...space, readOnly: false } });
    expect(hero(atLink).offsite?.text).toContain('once a day');
    expect(hero(atLink).offsite?.text).toContain(offsiteLinkUsage(space));
    expect(offsiteLine(atLink).text).not.toContain(offsiteLinkUsage(space));
    const ended = hero(
      copy({ provider: 'link', display: 'Whombat Link', link: { ...space, readOnly: true } }),
    );
    expect(ended.offsite?.text).not.toContain('once a day');
    expect(ended.offsite?.text).toContain(offsiteLinkUsage(space));
    expect(hero(copy()).offsite?.text).not.toContain('once a day');
    expect(hero(null).offsite).toBeNull();
    expect(hero(undefined).offsite).toBeNull();
  });
});

describe('the section', () => {
  it('says which step failed and when Whombat tries again', () => {
    const view = offsiteView(
      copy({
        state: 'failing',
        failedAttempts: 2,
        lastFailure: { at: hourAgo(), step: 'keys' },
        nextTryAt: '2026-11-28T09:30:00',
      }),
    );
    expect(view.problem).toContain(offsiteText().steps.keys);
    expect(view.problem).toContain('09:30');
    expect(offsiteView(copy()).problem).toBeNull();
    expect(offsiteView(copy({ state: 'copying' })).canCopy).toBe(false);
  });
});

describe('the form', () => {
  it('offers every storage, and keeps the place but never the key when changing it', () => {
    expect(OFFSITE_PRESETS.map((p) => p.provider)).toEqual(['b2', 'r2', 'hetzner', 'aws', 's3']);
    expect(offsiteFormFrom(copy())).toMatchObject({
      bucket: 'my-backups',
      folder: 'box',
      secretAccessKey: '',
    });
  });

  it('asks for what it needs, and splits a bucket’s address pasted whole', () => {
    const form = { ...offsiteFormFrom(null), accessKeyId: 'KEYID', secretAccessKey: 'shh' };
    expect(offsiteInput(form)).toBeNull();
    expect(
      offsiteInput({ ...form, endpoint: 'https://fsn1.your-objectstorage.com/Box-Backups/home/' }),
    ).toEqual({
      provider: 'b2',
      endpoint: 'https://fsn1.your-objectstorage.com',
      bucket: 'box-backups',
      folder: 'home',
      accessKeyId: 'KEYID',
      secretAccessKey: 'shh',
    });
    expect(
      offsiteInput({ ...form, endpoint: 's3.example.com', bucket: 'b', region: ' EU-1 ' }),
    ).toMatchObject({
      region: 'eu-1',
    });
  });

  it('says the step that failed in the person’s language', () => {
    const refused = new OperationError(
      'backup.setOffsite',
      409,
      'conflict',
      'The storage didn’t accept the key.',
      {
        code: 'backup_offsite_failed',
        step: 'keys',
      },
    );
    expect(offsiteErrorText(refused, 'nl')).toBe(offsiteText('nl').steps.keys);
  });
});

describe('Whombat Link as the place', () => {
  const atLink = (link: NonNullable<BackupOffsite['link']>) =>
    copy({ provider: 'link', display: 'Whombat Link', endpoint: '', bucket: '', folder: '', link });

  it('is offered only while Link offers Link Backup, with the account’s space', () => {
    expect(offsiteLinkChoice(undefined)).toBeNull();
    expect(offsiteLinkChoice({ available: false, on: false, quotaBytes: null, usedBytes: null })).toBeNull();
    const fresh = offsiteLinkChoice({ available: true, on: false, quotaBytes: null, usedBytes: null }, 'en');
    expect(fresh).toMatchObject({ title: 'Whombat Link' });
    expect(fresh?.meta).toMatch(/50\sGB/);
    // Another Whombat of the account turned it on already: its use is said.
    const on = offsiteLinkChoice(
      { available: true, on: true, quotaBytes: 50_000_000_000, usedBytes: 12_300_000_000 },
      'en',
    );
    expect(on?.meta).toContain('12.3');
    expect(
      offsiteLinkChoice({ available: true, on: false, quotaBytes: null, usedBytes: null }, 'nl')?.meta,
    ).not.toBe(fresh?.meta);
  });

  it('shows the space used, and Turn off for the account', () => {
    const view = offsiteView(
      atLink({ quotaBytes: 50_000_000_000, usedBytes: 12_300_000_000, readOnly: false, deleteAt: null }),
      'en',
    );
    expect(view.rows.map((r) => r.value).join(' ')).toMatch(/12\.3\sGB.*50\sGB/);
    expect(view.rows[0]?.value).toBe('Whombat Link');
    expect(view.kept).toBeNull();
    expect(view.canCopy).toBe(true);
    expect(view.remove.label).toBe(offsiteText('en').link.turnOff);
    expect(view.remove.lead).toContain('30');
  });

  it('says until when a read-only copy is kept, and copies nothing new', () => {
    const view = offsiteView(
      atLink({ quotaBytes: 50_000_000_000, usedBytes: 1, readOnly: true, deleteAt: '2027-01-09T12:00:00Z' }),
      'en',
    );
    expect(view.kept).toContain('9 January');
    expect(view.canCopy).toBe(false);
    expect(view.readOnly).toBe(true);
    expect(view.line.dot).toBe('warn');
    expect(offsiteView(atLink({ quotaBytes: 1, usedBytes: 1, readOnly: true, deleteAt: null })).kept).toBe(
      offsiteText().link.keptSoon,
    );
  });

  it('offers Turn on for a read-only copy only while Link offers Link Backup again', () => {
    const readOnly = atLink({
      quotaBytes: 1,
      usedBytes: 1,
      readOnly: true,
      deleteAt: '2027-01-09T12:00:00Z',
    });
    expect(offsiteView(readOnly, 'en').turnOn).toBe(false);
    expect(offsiteView(readOnly, 'en', { linkAvailable: false }).turnOn).toBe(false);
    expect(offsiteView(readOnly, 'en', { linkAvailable: true }).turnOn).toBe(true);
    // A copy that is copying has Copy now, never Turn on.
    const on = atLink({ quotaBytes: 1, usedBytes: 1, readOnly: false, deleteAt: null });
    expect(offsiteView(on, 'en', { linkAvailable: true }).turnOn).toBe(false);
  });

  it('lets this Whombat stop using a read-only copy, without turning Link Backup off for the account', () => {
    const T = offsiteText('en').link;
    const view = offsiteView(
      atLink({ quotaBytes: 1, usedBytes: 1, readOnly: true, deleteAt: '2027-01-09T12:00:00Z' }),
      'en',
      { linkAvailable: true },
    );
    expect(view.remove.label).toBe(T.stopHere);
    expect(view.remove.label).not.toBe(T.turnOff);
    expect(view.remove.title).not.toBe(T.offTitle);
    expect(view.remove.lead).toContain('9 January');
    const nl = offsiteView(
      atLink({ quotaBytes: 1, usedBytes: 1, readOnly: true, deleteAt: '2027-01-09T12:00:00Z' }),
      'nl',
    );
    expect(nl.remove.label).toBe(offsiteText('nl').link.stopHere);
    expect(nl.remove.lead).toContain('9 januari');
    // No delete date known yet: it says the copies stay until they're deleted.
    expect(
      offsiteView(atLink({ quotaBytes: 1, usedBytes: 1, readOnly: true, deleteAt: null }), 'en').remove.lead,
    ).toBe(T.stopLeadSoon);
  });

  it('says from which day copying starts again while Link holds new copies, not the next try', () => {
    const held = (heldUntil: string | null) =>
      atLink({
        quotaBytes: 50_000_000_000,
        usedBytes: 50_000_000_000,
        readOnly: false,
        deleteAt: null,
        heldUntil,
      });
    const failing = {
      state: 'failing',
      failedAttempts: 1,
      lastFailure: { at: hourAgo(), step: 'held' },
      nextTryAt: '2026-11-28T09:30:00',
    } as const;
    const view = offsiteView({ ...held('2027-01-09T03:00:00Z'), ...failing }, 'en');
    expect(view.problem).toContain('9 January');
    expect(view.problem).toContain('30');
    expect(view.problem).not.toContain('09:30');
    expect(view.problem).not.toContain('{');
    expect(offsiteView({ ...held('2027-01-09T03:00:00Z'), ...failing }, 'nl').problem).toContain('9 januari');
    // The box hasn't heard the day yet: why it waits, without a day.
    const unknown = offsiteView({ ...held(null), ...failing }, 'en').problem;
    expect(unknown).toContain('30');
    expect(unknown).not.toContain('{');
    expect(unknown).not.toBe(view.problem);
    // The same words when setting the place up fails for it.
    const refused = new OperationError('backup.setOffsite', 409, 'conflict', 'Held.', {
      code: 'backup_offsite_failed',
      step: 'held',
    });
    expect(offsiteErrorText(refused, 'en')).toBe(unknown);
  });

  it('turns it on with the terms version the owner ticked', () => {
    expect(offsiteLinkInput('2026-12-09')).toEqual({ provider: 'link', terms: { version: '2026-12-09' } });
  });
});
