/** Pure banner mode & backup state decisions shared by web and mobile (`PasskeyMigrationBanner`). */
import type { PasskeySummary } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { type BannerBackupStatus, bannerBackupState, passkeyBannerMode } from './passkey-banner';

const pk = (patch: Partial<PasskeySummary> = {}): PasskeySummary => ({
  id: 'cred_1',
  accountId: 'acc_1',
  personName: 'Alex',
  name: 'iPhone',
  createdAt: '2026-12-01T00:00:00Z',
  lastUsedAt: null,
  synced: true,
  current: false,
  rpId: 'app.whombat.com',
  ownerHandle: 'wo1:abc',
  ...patch,
});

const backupWith = (bringBack: NonNullable<BannerBackupStatus['summary']['bringBack']>): BannerBackupStatus =>
  ({
    status: { destination: { configured: true, kind: 's3' } },
    summary: { bringBack },
  }) as unknown as BannerBackupStatus;

describe('bannerBackupState', () => {
  it('returns none when backups are not configured or local-only', () => {
    expect(bannerBackupState(null, 'cred_1')).toBe('none');
    expect(
      bannerBackupState(
        {
          status: { destination: { configured: true, kind: 'local' } },
          summary: { bringBack: { state: 'ready', setup: 'ready', verifiedAt: null } },
        } as unknown as BannerBackupStatus,
        'cred_1',
      ),
    ).toBe('none');
  });

  it('checks per-credential verification when verifiedCredentialIds is present', () => {
    const status = backupWith({
      state: 'ready',
      setup: 'verified',
      verifiedAt: '2026-12-01T00:00:00Z',
      verifiedCredentialIds: ['cred_other'],
      passkeys: 1,
      lockedAt: '2026-12-01T00:00:00Z',
      nasCopyAt: null,
      paperAt: null,
    });
    expect(bannerBackupState(status, 'cred_1')).toBe('unverified');
    expect(bannerBackupState(status, 'cred_other')).toBe('verified');
  });
});

describe('passkeyBannerMode', () => {
  it('returns null for members on unified app, and legacyMove on legacy box host', () => {
    expect(passkeyBannerMode({ place: 'unified', member: true, mine: [], backup: null })).toBeNull();
    expect(passkeyBannerMode({ place: 'legacy', member: true, mine: [], backup: null })).toBe('legacyMove');
    expect(passkeyBannerMode({ place: 'unified', member: false, mine: null, backup: null })).toBeNull();
  });

  it('returns setup when no passkeys exist anywhere on the unified app', () => {
    expect(
      passkeyBannerMode({
        place: 'unified',
        member: false,
        mine: [],
        backup: null,
        yourKey: null,
        controlPasskeys: [],
        kitEnvelopes: [],
      }),
    ).toBe('setup');
  });

  it('returns switch when legacy passkeys exist and the unified key is not yet linked', () => {
    expect(
      passkeyBannerMode({
        place: 'unified',
        member: false,
        mine: [pk({ id: 'old_1', rpId: 'whombat.app' })],
        backup: null,
        yourKey: null,
        controlPasskeys: [],
        kitEnvelopes: [],
      }),
    ).toBe('switch');
  });

  it('returns finish when unified key is present alongside older passkeys or unverified backups', () => {
    expect(
      passkeyBannerMode({
        place: 'unified',
        member: false,
        mine: [pk({ id: 'uni_1', rpId: 'app.whombat.com' }), pk({ id: 'old_1', rpId: 'whombat.app' })],
        backup: null,
        yourKey: {
          credentialId: 'uni_1',
          ownerHandle: 'wo1:abc',
          rpId: 'app.whombat.com',
          createdAt: '2026-12-01T00:00:00Z',
          appliancesCount: 1,
        },
        controlPasskeys: [],
        kitEnvelopes: [],
      }),
    ).toBe('finish');
  });

  it('returns null on unified app and legacyMove on legacy host once fully switched', () => {
    const common = {
      member: false,
      mine: [pk({ id: 'uni_1', rpId: 'app.whombat.com' })],
      backup: null,
      yourKey: {
        credentialId: 'uni_1',
        ownerHandle: 'wo1:abc',
        rpId: 'app.whombat.com' as const,
        createdAt: '2026-12-01T00:00:00Z',
        appliancesCount: 1,
      },
      controlPasskeys: [],
      kitEnvelopes: [],
    };
    expect(passkeyBannerMode({ ...common, place: 'unified' })).toBeNull();
    expect(passkeyBannerMode({ ...common, place: 'legacy' })).toBe('legacyMove');
  });
});
