import { newPasskeyOwner } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import type { Passkey } from './control';
import {
  type BoxPasskeyLike,
  classifyBoxPasskey,
  classifyBoxPasskeys,
  computeMigrationSummary,
  type MigrationBoxInput,
} from './passkey-migration';

const HANDLE_U = newPasskeyOwner().userHandle;
const HANDLE_A = newPasskeyOwner().userHandle;
const HANDLE_L = newPasskeyOwner().userHandle;

const pk = (patch: Partial<BoxPasskeyLike>): BoxPasskeyLike => ({
  id: 'cred_1',
  name: 'iCloud Keychain',
  rpId: null,
  ownerHandle: null,
  ...patch,
});

const box = (patch: Partial<MigrationBoxInput> = {}): MigrationBoxInput => ({
  device: 'dev_work',
  name: 'Cybex BV',
  kind: 'whombat',
  host: 'work.whombat.app',
  enrolled: true,
  reachable: true,
  protocolMinor: 128,
  passkeys: [],
  backupState: 'none',
  ...patch,
});

describe('classifyBoxPasskey', () => {
  it('distinguishes unified, adoptable shared, legacy personal, box-scoped, and legacy account passkeys', () => {
    expect(classifyBoxPasskey(pk({ rpId: 'app.whombat.com', ownerHandle: HANDLE_U }))).toBe('unified');
    expect(classifyBoxPasskey(pk({ rpId: null, ownerHandle: HANDLE_A }))).toBe('adoptable_shared');
    expect(classifyBoxPasskey(pk({ rpId: 'whombat.app', ownerHandle: HANDLE_L }))).toBe('legacy_personal');
    expect(classifyBoxPasskey(pk({ rpId: 'work.whombat.app' }))).toBe('box_host');
    expect(classifyBoxPasskey(pk({ rpId: null, ownerHandle: null }))).toBe('legacy_account');
  });

  it('groups box passkeys cleanly', () => {
    const grouped = classifyBoxPasskeys([
      pk({ id: 'u1', rpId: 'app.whombat.com', ownerHandle: HANDLE_U }),
      pk({ id: 'a1', rpId: null, ownerHandle: HANDLE_A }),
      pk({ id: 'l1', rpId: 'whombat.app', ownerHandle: HANDLE_L }),
      pk({ id: 'b1', rpId: 'work.whombat.app' }),
      pk({ id: 'c1', rpId: null }),
    ]);
    expect(grouped.unified.map((p) => p.id)).toEqual(['u1']);
    expect(grouped.adoptableShared.map((p) => p.id)).toEqual(['a1']);
    expect(grouped.legacyPersonal.map((p) => p.id)).toEqual(['l1']);
    expect(grouped.boxHost.map((p) => p.id)).toEqual(['b1']);
    expect(grouped.legacyAccount.map((p) => p.id)).toEqual(['c1']);
    // Only explicit legacy (`whombat.app` and `<box>.whombat.app`) rows are box-retirable; null-rpId keys stay live.
    expect(grouped.allLegacy.map((p) => p.id)).toEqual(['l1', 'b1']);
  });
});

describe('computeMigrationSummary', () => {
  it('chooses adopt when an existing wo1: shared passkey exists and no unified key exists yet', () => {
    const summary = computeMigrationSummary({
      boxes: [
        box({
          passkeys: [pk({ id: 'shared_1', rpId: null, ownerHandle: HANDLE_A })],
        }),
      ],
    });
    expect(summary.keyAction).toBe('adopt');
    expect(summary.targetCredentialId).toBe('shared_1');
    expect(summary.shouldPromptMigration).toBe(true);
    expect(summary.overall).toBe('needed');
  });

  it('ignores an orphaned box-only wo1: passkey that Control no longer holds and chooses create instead', () => {
    const summary = computeMigrationSummary({
      controlPasskeys: [],
      kitEnvelopes: [],
      boxes: [
        box({
          passkeys: [
            pk({ id: 'orphaned_old_spk', rpId: null, ownerHandle: HANDLE_A }),
            pk({ id: 'legacy_personal', rpId: 'whombat.app', ownerHandle: HANDLE_L }),
          ],
        }),
      ],
    });
    expect(summary.keyAction).toBe('create');
    expect(summary.targetCredentialId).toBeNull();
  });

  it('chooses reuse when yourKey is set or any box already has an app.whombat.com key', () => {
    const summary = computeMigrationSummary({
      yourKey: {
        credentialId: 'uni_1',
        rpId: 'app.whombat.com',
        ownerHandle: HANDLE_A,
        createdAt: '2026-12-01T00:00:00Z',
        appliancesCount: 1,
      },
      boxes: [
        box({
          device: 'dev_work',
          passkeys: [
            pk({ id: 'uni_1', rpId: 'app.whombat.com', ownerHandle: 'wo1:uni' }),
            pk({ id: 'old_1', rpId: 'whombat.app', ownerHandle: 'wo1:old' }),
          ],
          backupState: 'verified',
        }),
      ],
    });
    expect(summary.keyAction).toBe('reuse');
    expect(summary.targetCredentialId).toBe('uni_1');
    expect(summary.boxes[0]?.status).toBe('ready_to_retire');
    expect(summary.boxes[0]?.canRetireLegacy).toBe(true);
  });

  it('blocks retirement and holds password-manager domains while backups are unverified', () => {
    const summary = computeMigrationSummary({
      yourKey: {
        credentialId: 'uni_1',
        rpId: 'app.whombat.com',
        ownerHandle: HANDLE_A,
        createdAt: '2026-12-01T00:00:00Z',
        appliancesCount: 1,
      },
      boxes: [
        box({
          device: 'dev_work',
          name: 'Cybex BV',
          host: 'work.whombat.app',
          passkeys: [
            pk({ id: 'uni_1', rpId: 'app.whombat.com', ownerHandle: 'wo1:uni' }),
            pk({ id: 'old_1', rpId: 'work.whombat.app' }),
          ],
          backupState: 'unverified',
        }),
      ],
    });
    expect(summary.boxes[0]?.status).toBe('backups_pending');
    expect(summary.boxes[0]?.needsBackupVerify).toBe(true);
    expect(summary.boxes[0]?.canRetireLegacy).toBe(false);
    expect(summary.cleanup.safeToDelete).toEqual([]);
    expect(summary.cleanup.keepForNow.map((h) => h.domain)).toEqual(['whombat.app', 'work.whombat.app']);
    expect(summary.cleanup.keepForNow.every((h) => h.reason === 'backups_unverified')).toBe(true);
  });

  it('NEVER marks whombat.app or an offline box subdomain safe to delete while another box is offline', () => {
    const summary = computeMigrationSummary({
      yourKey: {
        credentialId: 'uni_1',
        rpId: 'app.whombat.com',
        ownerHandle: HANDLE_A,
        createdAt: '2026-12-01T00:00:00Z',
        appliancesCount: 1,
      },
      boxes: [
        box({
          device: 'dev_work',
          name: 'Cybex BV',
          host: 'work.whombat.app',
          passkeys: [pk({ id: 'uni_1', rpId: 'app.whombat.com', ownerHandle: 'wo1:uni' })],
          backupState: 'verified',
          legacyRetired: true,
        }),
        box({
          device: 'dev_home',
          name: 'Home',
          host: 'home.whombat.app',
          enrolled: false,
          reachable: false,
          passkeys: null,
        }),
      ],
    });
    expect(summary.overall).toBe('complete_with_holds');
    expect(summary.cleanup.safeToDelete.map((d) => d.domain)).toEqual(['work.whombat.app']);
    expect(summary.cleanup.keepForNow).toEqual([
      { domain: 'whombat.app', reason: 'box_offline', boxNames: ['Home'] },
      { domain: 'home.whombat.app', reason: 'box_offline', boxNames: ['Home'] },
    ]);
  });

  it('marks whombat.app, box subdomains, and older control passkeys safe to delete once every box is done', () => {
    const legacyControl: Passkey = {
      id: 'old_ctrl_1',
      name: 'MacBook Touch ID (old)',
      appliance: null,
      createdAt: '2026-01-01T00:00:00Z',
      lastUsedAt: null,
      owner: null,
    };
    const summary = computeMigrationSummary({
      yourKey: {
        credentialId: 'uni_1',
        rpId: 'app.whombat.com',
        ownerHandle: HANDLE_A,
        createdAt: '2026-12-01T00:00:00Z',
        appliancesCount: 1,
      },
      controlPasskeys: [legacyControl],
      boxes: [
        box({
          device: 'dev_work',
          name: 'Cybex BV',
          host: 'work.whombat.app',
          passkeys: [pk({ id: 'uni_1', rpId: 'app.whombat.com', ownerHandle: 'wo1:uni' })],
          backupState: 'verified',
          legacyRetired: true,
          hadLegacyPersonal: true,
        }),
        box({
          device: 'dev_homebox',
          name: 'Whombat Home',
          kind: 'homebox',
          host: null,
          enrolled: true,
          reachable: true,
          hasUnifiedKey: true,
        }),
        box({
          device: 'dev_home',
          name: 'Home',
          host: 'home.whombat.app',
          passkeys: [pk({ id: 'uni_1', rpId: 'app.whombat.com', ownerHandle: 'wo1:uni' })],
          backupState: 'none',
          legacyRetired: true,
        }),
      ],
    });
    expect(summary.counts).toMatchObject({ total: 3, done: 3, remaining: 0 });
    expect(summary.cleanup.keep).toEqual({
      domain: 'app.whombat.com',
      credentialId: 'uni_1',
      label: 'Your Whombats',
    });
    expect(summary.cleanup.keepForNow).toEqual([]);
    expect(summary.cleanup.safeToDelete.map((d) => d.domain)).toEqual([
      'whombat.app',
      'work.whombat.app',
      'home.whombat.app',
      'app.whombat.com',
    ]);
    expect(summary.cleanup.safeToDelete.at(-1)?.olderNames).toEqual(['MacBook Touch ID (old)']);
  });

  it('does NOT mark whombat.app safe to delete when no whombat.app passkey was observed', () => {
    const summary = computeMigrationSummary({
      yourKey: {
        credentialId: 'uni_1',
        rpId: 'app.whombat.com',
        ownerHandle: HANDLE_A,
        createdAt: '2026-12-01T00:00:00Z',
        appliancesCount: 1,
      },
      boxes: [
        box({
          device: 'dev_work',
          name: 'Cybex BV',
          host: 'work.whombat.app',
          passkeys: [pk({ id: 'uni_1', rpId: 'app.whombat.com', ownerHandle: 'wo1:uni' })],
          backupState: 'verified',
          legacyRetired: true,
        }),
      ],
    });
    expect(summary.cleanup.safeToDelete.map((d) => d.domain)).toEqual(['work.whombat.app']);
  });

  it('protects credentials locking retired Whombats’ backup kits from deletion and holds unknown inspection safely', () => {
    const retiredKitKey: Passkey = {
      id: 'old_ctrl_kit',
      name: 'Old MacBook',
      appliance: null,
      createdAt: '2026-01-01T00:00:00Z',
      lastUsedAt: null,
      owner: null,
    };
    const summary = computeMigrationSummary({
      yourKey: {
        credentialId: 'uni_1',
        rpId: 'app.whombat.com',
        ownerHandle: HANDLE_A,
        createdAt: '2026-12-01T00:00:00Z',
        appliancesCount: 1,
      },
      controlPasskeys: [retiredKitKey],
      kitEnvelopes: [
        {
          credentialId: 'old_ctrl_kit',
          rpId: 'app.whombat.com',
          appliancePeerId: '12D3KooWRetiredBox',
          applianceName: 'Retired Studio',
        },
        {
          credentialId: 'old_whombat_app',
          rpId: 'whombat.app',
          appliancePeerId: '12D3KooWRetiredBox2',
          applianceName: 'Old Home',
        },
      ],
      boxes: [
        box({
          device: 'dev_work',
          peerId: '12D3KooWActiveWork',
          name: 'Cybex BV',
          host: 'work.whombat.app',
          passkeys: [pk({ id: 'uni_1', rpId: 'app.whombat.com', ownerHandle: 'wo1:uni' })],
          backupState: 'verified',
          legacyRetired: true,
        }),
      ],
    });
    expect(summary.protectedControlPasskeyIds).toEqual(['old_ctrl_kit']);
    expect(summary.legacyControlPasskeys).toEqual([]);
    expect(summary.cleanup.keepForNow).toEqual([
      { domain: 'whombat.app', reason: 'retired_backup_kit', boxNames: ['Old Home'] },
      { domain: 'app.whombat.com', reason: 'retired_backup_kit', boxNames: ['Retired Studio'] },
    ]);
    expect(summary.cleanup.safeToDelete.map((d) => d.domain)).toEqual(['work.whombat.app']);

    // Failed live passkey inspection (passkeys: null) or unknown backup state MUST NOT mark a box done.
    const failedInspect = computeMigrationSummary({
      yourKey: {
        credentialId: 'uni_1',
        rpId: 'app.whombat.com',
        ownerHandle: HANDLE_A,
        createdAt: '2026-12-01T00:00:00Z',
        appliancesCount: 1,
      },
      boxes: [
        box({ device: 'dev_a', name: 'A', passkeys: null, hasUnifiedKey: true, backupState: 'verified' }),
        box({
          device: 'dev_b',
          name: 'B',
          passkeys: [pk({ id: 'uni_1', rpId: 'app.whombat.com', ownerHandle: 'wo1:uni' })],
          backupState: 'unknown',
        }),
      ],
    });
    expect(failedInspect.boxes[0]?.status).toBe('offline');
    expect(failedInspect.boxes[1]?.status).toBe('backups_pending');
    expect(failedInspect.cleanup.safeToDelete).toEqual([]);
  });

  it('holds whombat.app for a locked Home box without emitting a bogus subdomain entry', () => {
    const summary = computeMigrationSummary({
      boxes: [
        box({
          device: 'dev_homebox',
          name: 'Whombat Home',
          kind: 'homebox',
          host: 'house.whombat.app',
          enrolled: false,
          reachable: true,
          hasUnifiedKey: false,
        }),
      ],
    });
    expect(summary.boxes[0]?.status).toBe('locked');
    expect(summary.cleanup.safeToDelete).toEqual([]);
    expect(summary.cleanup.keepForNow).toEqual([
      { domain: 'whombat.app', reason: 'box_locked', boxNames: ['Whombat Home'] },
    ]);
  });

  it('fails closed when kitEnvelopes is null, protects kits on finished boxes without a target kit, and leaves other wo1: keys intact', () => {
    const plainCtrl: Passkey = {
      id: 'ctrl_old',
      name: 'Old Laptop',
      appliance: null,
      createdAt: '2026-01-01T00:00:00Z',
      lastUsedAt: null,
      owner: null,
    };
    const otherShared: Passkey = {
      id: 'ctrl_phone_shared',
      name: 'Android Shared',
      appliance: null,
      createdAt: '2026-01-01T00:00:00Z',
      lastUsedAt: null,
      owner: {
        kind: 'whombat.owner-passkey/1',
        credentialId: 'ctrl_phone_shared',
        userHandle: HANDLE_L,
        publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        revision: 1,
        appliances: [],
        sealedSeed: 'wbown1.a.b',
        signature: 'sig',
      },
    };
    const doneWork = box({
      device: 'dev_work',
      peerId: '12D3KooWActiveWork',
      name: 'Cybex BV',
      host: 'work.whombat.app',
      passkeys: [
        pk({ id: 'uni_1', rpId: 'app.whombat.com', ownerHandle: HANDLE_U }),
        pk({ id: 'phone_null', rpId: null, ownerHandle: null }),
        pk({ id: 'ctrl_phone_shared', rpId: null, ownerHandle: HANDLE_L }),
      ],
      backupState: 'verified',
      legacyRetired: false,
    });
    const hint = {
      credentialId: 'uni_1',
      rpId: 'app.whombat.com' as const,
      ownerHandle: HANDLE_U,
      createdAt: '2026-12-01T00:00:00Z',
      appliancesCount: 1,
    };

    // 1. Box with only unified + null-rpId keys reaches `done` cleanly (phone/shared null-rpId keys are not retired).
    // 2. When kitEnvelopes is null (fetch failed), removal AND whombat.app / subdomain cleanup fail closed!
    const failedKits = computeMigrationSummary({
      yourKey: hint,
      controlPasskeys: [plainCtrl, otherShared],
      kitEnvelopes: null,
      boxes: [{ ...doneWork, hadLegacyPersonal: true }],
    });
    expect(failedKits.boxes[0]?.status).toBe('done');
    expect(failedKits.canRemoveLegacyControl).toBe(false);
    expect(failedKits.legacyControlPasskeys).toEqual([]);
    expect(failedKits.protectedControlPasskeyIds).toEqual(['ctrl_old']);
    expect(failedKits.overall).not.toBe('complete');
    expect(failedKits.cleanup.safeToDelete).toEqual([]);
    expect(failedKits.cleanup.keepForNow.map((h) => h.domain)).toEqual(['whombat.app', 'work.whombat.app']);

    // 2b. Archived kit locked by a `<box>.whombat.app` subdomain key holds that subdomain even if a new box reuses the host.
    const subdomainKitHold = computeMigrationSummary({
      yourKey: hint,
      controlPasskeys: [],
      kitEnvelopes: [
        {
          credentialId: 'old_sub_key',
          rpId: 'work.whombat.app',
          appliancePeerId: '12D3KooWReplacedOldBox',
          applianceName: 'Old Studio',
        },
      ],
      boxes: [doneWork],
    });
    expect(subdomainKitHold.cleanup.safeToDelete).toEqual([]);
    expect(subdomainKitHold.cleanup.keepForNow).toEqual([
      { domain: 'work.whombat.app', reason: 'retired_backup_kit', boxNames: ['Old Studio'] },
    ]);

    // 2c. A cached whombat.app signed list naming a peer not among the visible boxes holds whombat.app
    // even when more visible boxes exist than legacy peers (e.g. 3 visible boxes [A, B, C] vs legacy [A, X]).
    const doneHome = box({
      device: 'dev_home',
      peerId: '12D3KooWActiveHome',
      name: 'Home',
      host: 'home.whombat.app',
      passkeys: [pk({ id: 'uni_1', rpId: 'app.whombat.com', ownerHandle: HANDLE_U })],
      backupState: 'none',
    });
    const doneLab = box({
      device: 'dev_lab',
      peerId: '12D3KooWActiveLab',
      name: 'Lab',
      host: 'lab.whombat.app',
      passkeys: [pk({ id: 'uni_1', rpId: 'app.whombat.com', ownerHandle: HANDLE_U })],
      backupState: 'none',
    });
    const hiddenLegacy = computeMigrationSummary({
      yourKey: hint,
      controlPasskeys: [],
      kitEnvelopes: [],
      boxes: [{ ...doneWork, hadLegacyPersonal: true }, doneHome, doneLab],
      knownLegacyPersonalPeers: ['12D3KooWActiveWork', '12D3KooWInvitedElsewhere'],
    });
    expect(hiddenLegacy.cleanup.safeToDelete.map((e) => e.domain)).not.toContain('whombat.app');
    expect(hiddenLegacy.cleanup.keepForNow).toContainEqual({
      domain: 'whombat.app',
      reason: 'invited_or_other_browser',
      boxNames: [],
    });
    expect(hiddenLegacy.cleanup.whombatAppInviteWarning).toBe(false);

    // When every legacy peer IS among the visible done boxes, whombat.app is safe to delete with an inline reminder.
    const safeWithWarning = computeMigrationSummary({
      yourKey: hint,
      controlPasskeys: [],
      kitEnvelopes: [],
      boxes: [{ ...doneWork, hadLegacyPersonal: true }],
      knownLegacyPersonalPeers: ['12D3KooWActiveWork'],
    });
    expect(safeWithWarning.cleanup.safeToDelete.map((e) => e.domain)).toContain('whombat.app');
    expect(safeWithWarning.cleanup.whombatAppInviteWarning).toBe(true);

    // 3. Even when `dev_work` is `done`, its Control kit stays protected unless a kit exists for `uni_1`.
    const activeKitNotCovered = computeMigrationSummary({
      yourKey: hint,
      controlPasskeys: [plainCtrl, otherShared],
      kitEnvelopes: [
        {
          credentialId: 'ctrl_old',
          rpId: 'app.whombat.com',
          appliancePeerId: '12D3KooWActiveWork',
          applianceName: 'Cybex BV',
        },
      ],
      boxes: [doneWork],
    });
    expect(activeKitNotCovered.canRemoveLegacyControl).toBe(false);
    expect(activeKitNotCovered.protectedControlPasskeyIds).toEqual(['ctrl_old']);
    expect(activeKitNotCovered.legacyControlPasskeys).toEqual([]);

    // 4. An older-generation unified kit does NOT cover a newer-generation legacy kit; once generation matches, it does.
    const olderGenUnified = computeMigrationSummary({
      yourKey: hint,
      controlPasskeys: [plainCtrl, otherShared],
      kitEnvelopes: [
        {
          credentialId: 'ctrl_old',
          rpId: 'app.whombat.com',
          appliancePeerId: '12D3KooWActiveWork',
          applianceName: 'Cybex BV',
          generation: 3,
        },
        {
          credentialId: 'uni_1',
          rpId: 'app.whombat.com',
          appliancePeerId: '12D3KooWActiveWork',
          applianceName: 'Cybex BV',
          generation: 2,
        },
      ],
      boxes: [doneWork],
    });
    expect(olderGenUnified.canRemoveLegacyControl).toBe(false);
    expect(olderGenUnified.protectedControlPasskeyIds).toEqual(['ctrl_old']);

    const activeKitCovered = computeMigrationSummary({
      yourKey: hint,
      controlPasskeys: [plainCtrl, otherShared],
      kitEnvelopes: [
        {
          credentialId: 'ctrl_old',
          rpId: 'app.whombat.com',
          appliancePeerId: '12D3KooWActiveWork',
          applianceName: 'Cybex BV',
          generation: 3,
        },
        {
          credentialId: 'uni_1',
          rpId: 'app.whombat.com',
          appliancePeerId: '12D3KooWActiveWork',
          applianceName: 'Cybex BV',
          generation: 3,
        },
      ],
      boxes: [doneWork],
    });
    expect(activeKitCovered.canRemoveLegacyControl).toBe(true);
    expect(activeKitCovered.legacyControlPasskeys.map((p) => p.id)).toEqual(['ctrl_old']);
  });

  it('marks a Whombat Home box below Home API 2.5 as needs_update and 2.5+ as open', () => {
    const summary = computeMigrationSummary({
      yourKey: {
        credentialId: 'uni_1',
        ownerHandle: HANDLE_U,
        rpId: 'app.whombat.com',
        createdAt: '2026-12-10T00:00:00Z',
        appliancesCount: 1,
      },
      controlPasskeys: [],
      kitEnvelopes: [],
      boxes: [
        {
          device: 'dev_home_old',
          peerId: '12D3KooWHomeOld',
          name: 'Old Home',
          kind: 'homebox',
          host: 'old-home.whombat.app',
          enrolled: true,
          reachable: true,
          protocolMinor: 4,
          hasUnifiedKey: false,
        },
        {
          device: 'dev_home_new',
          peerId: '12D3KooWHomeNew',
          name: 'New Home',
          kind: 'homebox',
          host: 'new-home.whombat.app',
          enrolled: true,
          reachable: true,
          protocolMinor: 6,
          hasUnifiedKey: false,
        },
      ],
    });
    expect(summary.boxes.find((b) => b.device === 'dev_home_old')?.status).toBe('needs_update');
    expect(summary.boxes.find((b) => b.device === 'dev_home_new')?.status).toBe('open');
  });
});
