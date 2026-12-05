/**
 * What the person sees of the 1Password sync (docs/decisions/onepassword-sync.md), and what it adds to the contracts it
 * touches: a Vault entry's source, a backup's item id and the guard's card.
 */
import { describe, expect, it } from 'vitest';
import { BackupVaultEntryRecord } from '../backup/records.js';
import {
  ONEPASSWORD_WATCH_CHECKS,
  ONEPASSWORD_WORDS,
  OnePasswordSyncView,
  onePasswordCheckedLine,
  onePasswordEntryLine,
  onePasswordGoneTitle,
  onePasswordHeldNames,
  onePasswordKeptLine,
  onePasswordRemovalsBody,
  onePasswordStatusLines,
  onePasswordWaitingLine,
} from './onepassword-view.js';
import { VaultEntry } from './schemas.js';

const ENTRY = 'vlt_entry1';

describe('what the person sees', () => {
  const NOW = '2026-11-24T14:05:00.000Z';
  const view = OnePasswordSyncView.parse({
    connectionId: 'con_1password',
    vaultTitle: 'Whombat',
    kept: 12,
    pending: 1,
    localOnly: 0,
    checkedAt: '2026-11-24T14:02:00.000Z',
    outcome: 'ok',
    problem: null,
    nextTryAt: null,
    failing: false,
    readOnly: false,
    syncing: false,
    notInVault: [{ itemId: 'fmx3tsd5v5bew74o3v2z2a7wf4', title: 'Bank card', reason: 'other_kind' }],
    removals: null,
  });

  it('says the counts and the last check', () => {
    expect(onePasswordKeptLine(view.kept)).toBe('12 logins and API tokens kept in step');
    expect(onePasswordKeptLine(1)).toBe('1 login or API token kept in step');
    expect(onePasswordCheckedLine(view.checkedAt, NOW, 'Europe/Amsterdam')).toBe('Last checked 3 min ago');
    expect(onePasswordCheckedLine(null, NOW, 'Europe/Amsterdam')).toBe('Not checked yet');
  });

  it('says the waiting, failing, paused and read-only lines', () => {
    expect(onePasswordStatusLines(view, 'Europe/Amsterdam')).toEqual([]);
    expect(
      onePasswordStatusLines(
        { ...view, outcome: 'waiting', nextTryAt: '2026-11-24T13:20:00.000Z' },
        'Europe/Amsterdam',
      ),
    ).toEqual([onePasswordWaitingLine('2026-11-24T13:20:00.000Z', 'Europe/Amsterdam')]);
    expect(onePasswordWaitingLine('2026-11-24T13:20:00.000Z', 'Europe/Amsterdam')).toContain('14:20');
    expect(onePasswordStatusLines({ ...view, outcome: 'failing', problem: null }, 'UTC')).toEqual([
      'Whombat can’t reach 1Password.',
    ]);
    const removals = {
      token: 't1',
      since: NOW,
      entries: ['a', 'b', 'c', 'd'].map((n) => ({ entryId: `vlt_${n}`, name: n })),
    };
    expect(onePasswordStatusLines({ ...view, outcome: 'paused', removals, readOnly: true }, 'UTC')).toEqual([
      '1Password says 4 items are gone',
      ONEPASSWORD_WORDS.readOnly,
    ]);
    expect(onePasswordGoneTitle(1)).toBe('1Password says 1 item is gone');
    // The card names the entries: up to three, then how many more.
    expect(onePasswordHeldNames(['Bank'])).toBe('Bank');
    expect(onePasswordHeldNames(['Bank', 'Mail'])).toBe('Bank and Mail');
    expect(onePasswordHeldNames(['Bank', 'Mail', 'Shop'])).toBe('Bank, Mail and Shop');
    expect(onePasswordHeldNames(['Bank', 'Mail', 'Shop', 'Wiki', 'Git'])).toBe('Bank, Mail, Shop and 2 more');
    expect(onePasswordRemovalsBody(['Bank'])).toContain('Remove it here too');
    expect(onePasswordRemovalsBody(['Bank', 'Mail'])).toContain('Bank and Mail');
  });

  it('says a synced entry’s line on its page', () => {
    expect(
      onePasswordEntryLine(
        { kind: 'onepassword', state: 'synced', syncedAt: '2026-11-24T14:03:00.000Z' },
        NOW,
        'UTC',
      ),
    ).toBe('Kept in step with 1Password · 2 min ago');
    expect(onePasswordEntryLine({ kind: 'onepassword', state: 'pending', syncedAt: null }, NOW, 'UTC')).toBe(
      'Waiting to go to 1Password',
    );
    expect(
      onePasswordEntryLine(
        { kind: 'onepassword', state: 'problem', syncedAt: null, problem: ONEPASSWORD_WORDS.readOnly },
        NOW,
        'UTC',
      ),
    ).toBe(ONEPASSWORD_WORDS.readOnly);
  });

  it('watches the guard and an unreachable 1Password from the start, and the limit only when asked', () => {
    expect(ONEPASSWORD_WATCH_CHECKS.map((c) => [c.check, c.nature, c.startsOn])).toEqual([
      ['onepassword.paused', 'you', true],
      // Only the person can mend it: the assistant doesn't use this connection.
      ['onepassword.unreachable', 'you', true],
      ['onepassword.limit', 'fyi', false],
    ]);
  });
});

describe('the contracts it adds to', () => {
  it('lets a Vault entry say it is kept in step, and an older one say nothing', () => {
    const entry = {
      id: ENTRY,
      name: 'Grafana',
      description: '',
      kind: 'login',
      url: 'https://grafana.example.com/login',
      auth: { type: 'form', username: 'mara' },
      secret: { set: true, setAt: '2026-11-24T09:00:00.000Z' },
      check: { status: 'unchecked', summary: '', checkedAt: null },
      agentOn: true,
      lastUsedAt: null,
      createdAt: '2026-11-24T09:00:00.000Z',
      updatedAt: '2026-11-24T09:00:00.000Z',
    };
    expect(VaultEntry.parse(entry).source).toBeUndefined();
    expect(
      VaultEntry.parse({
        ...entry,
        source: { kind: 'onepassword', state: 'synced', syncedAt: entry.updatedAt },
      }).source,
    ).toEqual({ kind: 'onepassword', state: 'synced', syncedAt: entry.updatedAt });
    expect(
      VaultEntry.safeParse({ ...entry, source: { kind: 'bitwarden', state: 'synced', syncedAt: null } })
        .success,
    ).toBe(false);
  });

  it('keeps an entry’s item id in a backup file, and reads a file from before without it', () => {
    const record = {
      type: 'vault_entry',
      id: ENTRY,
      kind: 'login',
      name: 'Grafana',
      createdAt: '2026-11-24T09:00:00.000Z',
    };
    expect(BackupVaultEntryRecord.parse(record).onepasswordItemId).toBeUndefined();
    expect(
      BackupVaultEntryRecord.parse({ ...record, onepasswordItemId: 'fmx3tsd5v5bew74o3v2z2a7wf4' })
        .onepasswordItemId,
    ).toBe('fmx3tsd5v5bew74o3v2z2a7wf4');
    expect(BackupVaultEntryRecord.safeParse({ ...record, onepasswordItemId: '../x' }).success).toBe(false);
  });
});
