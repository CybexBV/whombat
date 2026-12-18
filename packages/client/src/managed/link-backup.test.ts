import { LINK_BACKUP_KEEP_AFTER_END_DAYS } from '@whombat/protocol';
import { describe, expect, it } from 'vitest';
import type { LinkBackupAccount } from './control';
import { linkBackupLinkRuns, linkBackupText, linkBackupView } from './link-backup';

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

  it('without a running Link: no Turn on, only that Link Backup comes with Whombat Link', () => {
    const off = linkBackupView(backup(), { locale: 'en', linkRuns: false });
    expect(off?.action).toBeNull();
    expect(off?.note).toBeTruthy();
    const readOnly = linkBackupView(backup({ state: 'read_only', deleteAt: NOW / 1000 + 86_400 }), {
      locale: 'en',
      linkRuns: false,
    });
    expect(readOnly?.action).toBeNull();
    expect(readOnly?.line).toContain('kept until');
    // On while Link has just ended: turning it off still works.
    expect(linkBackupView(backup({ state: 'on' }), { linkRuns: false })?.action).toBe('off');
    expect(linkBackupView(backup(), { locale: 'en', linkRuns: true })).toMatchObject({
      action: 'on',
      note: null,
    });
    expect(linkBackupView(backup(), { locale: 'nl', linkRuns: false })?.note).not.toBe(off?.note);
  });

  it('Link runs with a running plan, or while a box still has Link (comped, or in its last week)', () => {
    const box = (state: 'on' | 'grace' | 'ended' | 'off') => ({
      device: 'dev_1',
      name: 'Home',
      state,
      since: 0,
      graceEndsAt: null,
      label: null,
      host: null,
      lastSeenAt: null,
    });
    const plan = (state: 'none' | 'trialing' | 'active' | 'past_due' | 'cancelled' | 'comp') => ({
      state,
      trialEndsAt: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      trialAvailable: false,
      boxes: 0,
    });
    for (const state of ['trialing', 'active', 'past_due', 'comp'] as const)
      expect(linkBackupLinkRuns({ plan: plan(state), boxes: [] })).toBe(true);
    expect(linkBackupLinkRuns({ plan: plan('none'), boxes: [] })).toBe(false);
    expect(linkBackupLinkRuns({ plan: plan('cancelled'), boxes: [box('ended')] })).toBe(false);
    expect(linkBackupLinkRuns({ plan: plan('cancelled'), boxes: [box('grace')] })).toBe(true);
    expect(linkBackupLinkRuns({ plan: plan('none'), boxes: [box('on')] })).toBe(true);
  });

  it('a gone Whombat’s copies: the day they are deleted, listed after the others', () => {
    const v = linkBackupView(
      backup({
        state: 'on',
        usedBytes: 16_000_000_000,
        spaces: [
          {
            id: 'lbs_gone',
            kind: 'repo',
            device: 'dev_gone',
            deviceName: 'Cabin',
            boxKind: 'whombat',
            bytes: 12_000_000_000,
            lastWriteAt: NOW / 1000 - 86_400 * 3,
            deleteAt: Date.parse('2027-01-09T12:00:00Z') / 1000,
          },
          {
            id: 'lbs_home',
            kind: 'repo',
            device: 'dev_home',
            deviceName: 'Home',
            boxKind: 'whombat',
            bytes: 4_000_000_000,
            lastWriteAt: NOW / 1000 - 3_600,
          },
        ],
      }),
      { now: NOW, locale: 'en' },
    );
    expect(v?.spaces[0]).toMatch(/^Home · /);
    expect(v?.spaces[1]).toMatch(/^Cabin · 12\sGB · .*9 January$/);
    expect(v?.spaces[1]).not.toContain('copied');
    const nl = linkBackupView(
      backup({
        spaces: [
          {
            id: 'lbs_gone',
            kind: 'repo',
            device: 'dev_gone',
            deviceName: 'Cabin',
            boxKind: 'whombat',
            bytes: 1,
            lastWriteAt: null,
            deleteAt: Date.parse('2027-01-09T12:00:00Z') / 1000,
          },
        ],
      }),
      { locale: 'nl' },
    );
    expect(nl?.spaces[0]).toContain('9 januari');
  });

  it('from Whombat Home: the same account setting in Home’s words, its homes and not Whombats', () => {
    for (const [locale, homes] of [
      ['en', 'homes'],
      ['nl', 'huizen'],
    ] as const) {
      const view = linkBackupView(backup(), { locale, app: 'home' });
      expect(view).toMatchObject({ action: 'on', tone: 'mut' });
      expect(view?.line).toMatch(/50\sGB/);
      expect(view?.line).toContain(homes);
      const text = linkBackupText(locale, 'home');
      const said = [view?.line, text.lead, text.offLead].join(' ');
      expect(said).not.toMatch(/Whombats/);
      // Turning it off stops every box of the account, not only the homes: it names the account.
      expect(text.offLead).not.toContain(homes);
      expect(text.offLead).toContain(String(LINK_BACKUP_KEEP_AFTER_END_DAYS));
      // Whombat's own page keeps its words.
      expect(linkBackupView(backup(), { locale })?.line).toMatch(/Whombats/);
    }
  });

  it('a Home box without a name is named as a Whombat Home', () => {
    const v = linkBackupView(
      backup({
        state: 'on',
        spaces: [
          {
            id: 'lbs_home_box',
            kind: 'blobs',
            device: 'dev_home_box',
            deviceName: null,
            boxKind: 'homebox',
            bytes: 2_000_000,
            lastWriteAt: null,
          },
        ],
      }),
      { locale: 'en' },
    );
    expect(v?.spaces[0]).toMatch(/^A Whombat Home · /);
  });
});
