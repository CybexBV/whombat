import { describe, expect, it } from 'vitest';
import type { LinkBackupAccount } from './control';
import { linkBackupText, linkBackupView } from './link-backup';

const NOW = Date.parse('2026-12-09T12:00:00Z');
const backup = (over: Partial<LinkBackupAccount> = {}): LinkBackupAccount => ({
  available: true,
  state: 'off',
  since: null,
  termsVersion: null,
  quotaBytes: 50_000_000_000,
  usedBytes: 0,
  trashBytes: 0,
  deleteAt: null,
  spaces: [],
  ...over,
});

describe('Link Backup on the account page', () => {
  it('shows nothing where Whombat Link doesn’t offer it', () => {
    expect(linkBackupView(backup({ available: false }))).toBeNull();
  });

  it('off: what it gives and Turn on', () => {
    const v = linkBackupView(backup(), { locale: 'en' });
    expect(v).toMatchObject({ action: 'on', tone: 'mut', spaces: [] });
    expect(v?.line).toMatch(/50\sGB/);
  });

  it('on: the space used and each Whombat’s share, largest first, and Turn off', () => {
    const space = (name: string | null, bytes: number, lastWriteAt: number | null) => ({
      id: `lbs_${bytes}`,
      kind: 'repo' as const,
      device: `dev_${bytes}`,
      deviceName: name,
      boxKind: 'whombat' as const,
      bytes,
      lastWriteAt,
    });
    const v = linkBackupView(
      backup({
        state: 'on',
        usedBytes: 12_300_000_000,
        spaces: [space(null, 1_000_000_000, null), space('Home', 11_300_000_000, NOW / 1000 - 7_200)],
      }),
      { now: NOW, locale: 'en' },
    );
    expect(v).toMatchObject({ action: 'off', tone: 'ok' });
    expect(v?.line).toMatch(/12\.3\sGB.*50\sGB/);
    expect(v?.spaces[0]).toMatch(/^Home · 11\.3\sGB · copied /);
    expect(v?.spaces[1]).toMatch(/^A Whombat · 1\sGB$/);
  });

  it('read-only: until when the copies are kept', () => {
    const v = linkBackupView(
      backup({ state: 'read_only', deleteAt: Date.parse('2027-01-09T12:00:00Z') / 1000 }),
      {
        locale: 'en',
      },
    );
    expect(v).toMatchObject({ action: 'on', tone: 'warn' });
    expect(v?.line).toContain('9 January');
    expect(linkBackupText('en').offLead).toContain('30');
  });
});
