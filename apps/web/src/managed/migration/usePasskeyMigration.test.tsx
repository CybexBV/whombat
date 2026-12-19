/**
 * Live orchestration tests for `usePasskeyMigration`:
 * - end-to-end in-place `adopt` of a Control `SPK` (`wo1:`) passkey when localStorage `PERSONAL_LIST` is empty,
 * - never calling WebAuthn `forget` during per-box legacy retirement,
 * - unlocking `backups_pending` when `retireLegacy` answers `backup_not_verified`,
 * - never deleting legacy Control passkeys that lock archived/retired Whombat backup kits.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import {
  type ApplianceRegistry,
  backupPasskeyText,
  type ControlSession,
  type KnownAppliance,
  type Passkey,
  PasskeyCancelled,
  type YourKeyHint,
} from '@whombat/client/managed';
import { OperationError } from '@whombat/client/session';
import { unifiedWords } from '@whombat/client/unified';
import { KIT_PRF_SALT_V2_B64 } from '@whombat/core/backup';
import {
  HOSTED_APP_RP_ID,
  newPasskeyOwner,
  sealPasskeyOwner,
  signOwnerPasskey,
  signYourKeyBind,
} from '@whombat/protocol/session';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedEnvironment } from '../connect';
import type { EndpointKey } from '../keys';

const mocks = vi.hoisted(() => ({
  linkPersonalPasskey: vi.fn(),
  makePersonalPasskey: vi.fn(),
  publishPersonalPasskeyList: vi.fn(),
  confirmPasskeyBackupCheck: vi.fn(),
  forget: vi.fn(),
  prf: vi.fn(),
  passkeysList: vi.fn(),
  backupStatus: vi.fn(),
  backupPasskeyKeySet: vi.fn(),
  backupPasskeyVerifyBegin: vi.fn(),
  retireLegacy: vi.fn(),
  personalListGet: vi.fn(),
  personalListPut: vi.fn(),
  personalListUnlinked: vi.fn(),
  readWebOwnHomeBoxes: vi.fn(),
  createHomeConnection: vi.fn(),
}));

vi.mock('@whombat/client/home-box-app', async (original) => ({
  ...(await original<typeof import('@whombat/client/home-box-app')>()),
  createHomeConnection: mocks.createHomeConnection,
}));

vi.mock('@whombat/client/managed', async (original) => ({
  ...(await original<typeof import('@whombat/client/managed')>()),
  linkPersonalPasskey: mocks.linkPersonalPasskey,
  makePersonalPasskey: mocks.makePersonalPasskey,
  publishPersonalPasskeyList: mocks.publishPersonalPasskeyList,
  confirmPasskeyBackupCheck: mocks.confirmPasskeyBackupCheck,
}));

vi.mock('@whombat/client/session', async (original) => {
  const real = await original<typeof import('@whombat/client/session')>();
  return {
    ...real,
    createSecureSession: () => {
      const openState = {
        status: 'open' as const,
        info: {
          account: { id: 'acc_owner' },
          protocol: { major: 1, minor: 128 },
        },
      };
      return {
        connect: vi.fn(),
        close: vi.fn(),
        state: () => openState,
        onState: () => () => {},
      };
    },
    sessionOps: {
      ...real.sessionOps,
      passkeysList: mocks.passkeysList,
      backupStatus: mocks.backupStatus,
      backupPasskeyKeySet: mocks.backupPasskeyKeySet,
      backupPasskeyVerifyBegin: mocks.backupPasskeyVerifyBegin,
      personalPasskeyRetireLegacy: mocks.retireLegacy,
    },
  };
});

vi.mock('../passkeyEnv', () => ({
  PASSKEYS: {
    forget: mocks.forget,
    get: vi.fn(),
    create: vi.fn(),
    prf: mocks.prf,
  },
}));

vi.mock('../personalPasskey', () => ({
  PERSONAL_LIST: {
    get: mocks.personalListGet,
    put: mocks.personalListPut,
    unlinked: mocks.personalListUnlinked,
  },
}));

vi.mock('../../features/homeBoxApp/stores', async (original) => ({
  ...(await original<typeof import('../../features/homeBoxApp/stores')>()),
  readWebOwnHomeBoxes: mocks.readWebOwnHomeBoxes,
}));

const { probeOwnAddressOpen, usePasskeyMigration } = await import('./usePasskeyMigration');

const PEER_WORK = '12D3KooWQ3BpNQUAmF3wTbNsGDk2RJhC9k1H7rpu97Vb2Q6hRfmQ';
const PEER_RETIRED = '12D3KooWRetiredBox1111111111111111111111111111111111';
const ACCOUNT_ID = 'acct_mara_123';

function makeOwnerPasskey(credId: string) {
  const owner = newPasskeyOwner();
  const prf = new Uint8Array(32).fill(7);
  const record = signOwnerPasskey(
    {
      kind: 'whombat.owner-passkey/1',
      credentialId: credId,
      userHandle: owner.userHandle,
      publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      revision: 1,
      appliances: [PEER_WORK],
      sealedSeed: sealPasskeyOwner(owner.seed, prf, credId),
    },
    owner.seed,
  );
  const issuedAt = Date.now();
  const proof = signYourKeyBind(
    { accountId: ACCOUNT_ID, credentialId: credId, ownerHandle: owner.userHandle, issuedAt },
    owner.seed,
  );
  return {
    owner,
    record,
    yourKeyBind: { credentialId: credId, ownerHandle: owner.userHandle, issuedAt, proof },
  };
}

function makeRegistry(items: KnownAppliance[]): ApplianceRegistry {
  return {
    list: () => items,
    get: (d: string) => items.find((i) => i.device === d) ?? null,
    put: vi.fn(),
    remove: vi.fn(),
  } as unknown as ApplianceRegistry;
}

const cloudSession = {
  account: { accountId: ACCOUNT_ID, email: 'mara@example.com', name: 'Mara' },
} as unknown as ControlSession;

const keyPair = {
  peerId: '12D3KooWBrowserEndpoint11111111111111111111111111111',
  identity: {
    peerId: '12D3KooWBrowserEndpoint11111111111111111111111111111',
    privateKey: new Uint8Array(32),
  },
} as unknown as EndpointKey;

describe('usePasskeyMigration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.personalListGet.mockReturnValue(null);
    mocks.personalListUnlinked.mockReturnValue([]);
    mocks.readWebOwnHomeBoxes.mockReturnValue([]);
    mocks.createHomeConnection.mockImplementation(({ box }: { box: string }) => {
      const session = {
        call: vi.fn(),
        passkeyContext: () => ({ homeBoxPeerId: box, appPeerId: '12D3KooWHomeAppKey', nonce: 'n1' }),
      };
      return {
        box,
        state: () => ({
          phase: 'open' as const,
          you: { person: 'hp_1', name: 'Mara', role: 'owner' as const },
          route: 'own_link' as const,
          api: { major: 2, minor: 6 },
          reach: null,
        }),
        session: () => session,
        subscribe: () => () => {},
        onLive: () => () => {},
        retry: vi.fn(),
        signInWithPasskey: vi.fn(),
        close: vi.fn(),
      };
    });
    mocks.publishPersonalPasskeyList.mockResolvedValue(undefined);
    mocks.forget.mockResolvedValue(undefined);
    vi.stubGlobal(
      'confirm',
      vi.fn(() => true),
    );
  });

  afterEach(() => {
    sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it('adopts an existing SPK wo1: passkey end-to-end when localStorage PERSONAL_LIST is empty', async () => {
    const spk = makeOwnerPasskey('cred_spk_1');
    const controlPasskey: Passkey = {
      id: 'cred_spk_1',
      name: 'MacBook Shared Key',
      appliance: PEER_WORK,
      createdAt: '2026-01-01T00:00:00Z',
      lastUsedAt: null,
      owner: spk.record,
    };
    const setYourKey = vi.fn(
      async (): Promise<YourKeyHint> => ({
        credentialId: 'cred_spk_1',
        ownerHandle: spk.owner.userHandle,
        rpId: HOSTED_APP_RP_ID,
        createdAt: '2026-01-01T00:00:00Z',
        appliancesCount: 1,
      }),
    );
    const env = {
      connector: vi.fn(() => ({})),
      control: {
        linkAccount: vi.fn(async () => ({
          plan: { state: 'active', boxes: 1 },
          boxes: [
            {
              device: 'dev_work',
              name: 'Studio Ops',
              kind: 'whombat',
              state: 'on',
              host: 'work.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
          ],
        })),
        yourKey: vi.fn(async () => null),
        setYourKey,
        passkeys: vi.fn(async () => [controlPasskey]),
        kitEnvelopes: vi.fn(async () => []),
        deletePasskey: vi.fn(async () => {}),
        retirePasskey: vi.fn(async () => {}),
      },
    } as unknown as ManagedEnvironment;

    mocks.passkeysList.mockResolvedValue({
      passkeys: [
        {
          id: 'cred_spk_1',
          name: 'MacBook Shared Key',
          accountId: 'acc_owner',
          rpId: null,
          ownerHandle: spk.owner.userHandle,
        },
      ],
    });
    mocks.backupStatus.mockResolvedValue({ summary: { bringBack: { state: 'none' } } });
    mocks.linkPersonalPasskey.mockResolvedValue({
      credentialId: 'cred_spk_1',
      list: { record: spk.record, places: [{ appliance: PEER_WORK, host: 'work.whombat.app' }] },
      outcomes: [
        { appliance: PEER_WORK, name: 'Studio Ops', kind: 'linked', passkey: null, backups: 'skipped' },
      ],
      yourKeyBind: spk.yourKeyBind,
    });

    const registry = makeRegistry([
      {
        device: 'dev_work',
        orgId: 'org_1',
        name: 'Studio Ops',
        peerId: PEER_WORK,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
        ownAddress: 'https://work.whombat.app/',
      },
    ]);

    const { result } = renderHook(() =>
      usePasskeyMigration({ env, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.summary.keyAction).toBe('adopt');
    expect(result.current.summary.targetCredentialId).toBe('cred_spk_1');

    // If the older passkey isn't in this password manager and the user dismisses the prompt, offer "Create a new one".
    mocks.linkPersonalPasskey.mockRejectedValueOnce(new PasskeyCancelled());
    await act(async () => {
      await result.current.linkAllConnected();
    });
    expect(result.current.hintMissingOffer).toBe(true);

    await act(async () => {
      await result.current.linkAllConnected();
    });
    expect(result.current.hintMissingOffer).toBe(false);

    // Seeded `list` from Control's owner record (not null!) and passed `bindAccountId`.
    expect(mocks.linkPersonalPasskey).toHaveBeenCalledWith(
      expect.objectContaining({
        list: { record: spk.record, places: [] },
        credentialId: 'cred_spk_1',
        bindAccountId: ACCOUNT_ID,
      }),
    );
    expect(setYourKey).toHaveBeenCalledWith(spk.yourKeyBind);
    expect(mocks.publishPersonalPasskeyList).toHaveBeenCalledOnce();
  });

  it('never calls PASSKEYS.forget on per-box retire and unlocks backups_pending on backup_not_verified', async () => {
    const unified = makeOwnerPasskey('cred_uni_1');
    const env = {
      connector: vi.fn(() => ({})),
      control: {
        linkAccount: vi.fn(async () => ({
          plan: { state: 'active', boxes: 1 },
          boxes: [
            {
              device: 'dev_work',
              name: 'Studio Ops',
              kind: 'whombat',
              state: 'on',
              host: 'work.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
          ],
        })),
        yourKey: vi.fn(
          async (): Promise<YourKeyHint> => ({
            credentialId: 'cred_uni_1',
            ownerHandle: unified.owner.userHandle,
            rpId: HOSTED_APP_RP_ID,
            createdAt: '2026-01-01T00:00:00Z',
            appliancesCount: 1,
          }),
        ),
        passkeys: vi.fn(async () => []),
        kitEnvelopes: vi.fn(async () => []),
        deletePasskey: vi.fn(async () => {}),
        retirePasskey: vi.fn(async () => {}),
      },
    } as unknown as ManagedEnvironment;

    mocks.passkeysList.mockResolvedValue({
      passkeys: [
        {
          id: 'cred_uni_1',
          name: 'Unified',
          accountId: 'acc_owner',
          rpId: HOSTED_APP_RP_ID,
          ownerHandle: unified.owner.userHandle,
        },
        {
          id: 'cred_old_box',
          name: 'Old Chrome',
          accountId: 'acc_owner',
          rpId: 'work.whombat.app',
          ownerHandle: null,
        },
      ],
    });
    // Server claims aggregate verified, so client initially sees ready_to_retire, then server refuses with backup_not_verified.
    mocks.backupStatus.mockResolvedValue({ summary: { bringBack: { state: 'ready', setup: 'verified' } } });
    mocks.retireLegacy.mockRejectedValueOnce(
      new OperationError('personalPasskey.retireLegacy', 409, 'conflict', 'Verify first', {
        code: 'backup_not_verified',
      }),
    );

    const registry = makeRegistry([
      {
        device: 'dev_work',
        orgId: 'org_1',
        name: 'Studio Ops',
        peerId: PEER_WORK,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
        ownAddress: 'https://work.whombat.app/',
      },
    ]);

    const { result } = renderHook(() =>
      usePasskeyMigration({ env, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.summary.boxes[0]?.status).toBe('ready_to_retire');

    await act(async () => {
      await result.current.retireLegacyOnBox('dev_work');
    });

    expect(result.current.summary.boxes[0]?.status).toBe('backups_pending');
    expect(result.current.error).toBe(backupPasskeyText('en').verify);
    expect(mocks.forget).not.toHaveBeenCalled();

    // Now succeed on retire: still must NOT call PASSKEYS.forget during per-box retire.
    mocks.retireLegacy.mockResolvedValueOnce({
      removed: [{ id: 'cred_old_box', rpId: null, name: 'Old Chrome' }],
    });
    mocks.backupStatus.mockResolvedValue({
      summary: { bringBack: { state: 'ready', setup: 'verified', verifiedCredentialIds: ['cred_uni_1'] } },
    });
    await act(async () => {
      await result.current.refresh();
    });
    await act(async () => {
      await result.current.retireLegacyOnBox('dev_work');
    });
    expect(mocks.forget).not.toHaveBeenCalled();
  });

  it('skips retiring legacy Control passkeys that still lock a retired Whombat backup kit', async () => {
    const unified = makeOwnerPasskey('cred_uni_1');
    const deletePasskey = vi.fn(async () => {});
    const retirePasskey = vi.fn(async () => {});
    const env = {
      connector: vi.fn(() => ({})),
      control: {
        linkAccount: vi.fn(async () => ({
          plan: { state: 'active', boxes: 1 },
          boxes: [
            {
              device: 'dev_work',
              name: 'Studio Ops',
              kind: 'whombat',
              state: 'on',
              host: 'work.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
          ],
        })),
        yourKey: vi.fn(
          async (): Promise<YourKeyHint> => ({
            credentialId: 'cred_uni_1',
            ownerHandle: unified.owner.userHandle,
            rpId: HOSTED_APP_RP_ID,
            createdAt: '2026-01-01T00:00:00Z',
            appliancesCount: 1,
          }),
        ),
        passkeys: vi.fn(
          async (): Promise<Passkey[]> => [
            {
              id: 'pk_protected',
              name: 'Old Laptop (Retired Kit)',
              appliance: null,
              createdAt: '2026-01-01T00:00:00Z',
              lastUsedAt: null,
              owner: null,
            },
            {
              id: 'pk_safe',
              name: 'Old Browser',
              appliance: null,
              createdAt: '2026-01-01T00:00:00Z',
              lastUsedAt: null,
              owner: null,
            },
          ],
        ),
        kitEnvelopes: vi.fn(async () => [
          {
            id: 'kit_1',
            credentialId: 'pk_protected',
            rpId: HOSTED_APP_RP_ID,
            appliance: PEER_RETIRED,
            whombatName: 'Retired Studio',
            retired: true,
            salt: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
            generation: 1,
            envelope: 'wbkit1.aaa.bbb',
            createdAt: '2026-01-01T00:00:00Z',
          },
        ]),
        deletePasskey,
        retirePasskey,
      },
    } as unknown as ManagedEnvironment;

    mocks.passkeysList.mockResolvedValue({
      passkeys: [
        {
          id: 'cred_uni_1',
          name: 'Unified',
          accountId: 'acc_owner',
          rpId: HOSTED_APP_RP_ID,
          ownerHandle: unified.owner.userHandle,
        },
      ],
    });
    mocks.backupStatus.mockResolvedValue({ summary: { bringBack: { state: 'none' } } });

    const registry = makeRegistry([
      {
        device: 'dev_work',
        orgId: 'org_1',
        name: 'Studio Ops',
        peerId: PEER_WORK,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
        ownAddress: 'https://work.whombat.app/',
      },
    ]);

    const { result } = renderHook(() =>
      usePasskeyMigration({ env, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.summary.protectedControlPasskeyIds).toEqual(['pk_protected']);
    expect(result.current.summary.legacyControlPasskeys.map((p) => p.id)).toEqual(['pk_safe']);

    await act(async () => {
      await result.current.removeLegacyControlPasskeys();
    });

    expect(retirePasskey).toHaveBeenCalledTimes(1);
    expect(retirePasskey).toHaveBeenCalledWith('pk_safe', {
      replacementId: 'cred_uni_1',
      expectedRevision: null,
      checkedAppliances: [PEER_WORK],
    });
    expect(retirePasskey).not.toHaveBeenCalledWith('pk_protected', expect.anything());
    expect(deletePasskey).not.toHaveBeenCalled();
  });

  it('recovers from backup_passkey_saving in verifyBackups by arming and verifying in one PRF touch', async () => {
    const unified = makeOwnerPasskey('cred_uni_1');
    const env = {
      connector: vi.fn(() => ({})),
      control: {
        linkAccount: vi.fn(async () => ({
          plan: { state: 'active', boxes: 1 },
          boxes: [
            {
              device: 'dev_work',
              name: 'Studio Ops',
              kind: 'whombat',
              state: 'on',
              host: 'work.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
          ],
        })),
        yourKey: vi.fn(
          async (): Promise<YourKeyHint> => ({
            credentialId: 'cred_uni_1',
            ownerHandle: unified.owner.userHandle,
            rpId: HOSTED_APP_RP_ID,
            createdAt: '2026-01-01T00:00:00Z',
            appliancesCount: 1,
          }),
        ),
        passkeys: vi.fn(async () => []),
        kitEnvelopes: vi.fn(async () => []),
        deletePasskey: vi.fn(async () => {}),
        retirePasskey: vi.fn(async () => {}),
      },
    } as unknown as ManagedEnvironment;

    mocks.passkeysList.mockResolvedValue({
      passkeys: [
        {
          id: 'cred_uni_1',
          name: 'Unified',
          accountId: 'acc_owner',
          rpId: HOSTED_APP_RP_ID,
          ownerHandle: unified.owner.userHandle,
        },
      ],
    });
    mocks.backupStatus.mockResolvedValue({ summary: { bringBack: { state: 'ready', setup: 'verify' } } });
    const check = {
      credentialId: 'cred_uni_1',
      salt: KIT_PRF_SALT_V2_B64,
      envelope: 'wbkit1.a.b',
      challenge: 'wbkit1.c.d',
    };
    mocks.backupPasskeyVerifyBegin
      .mockRejectedValueOnce(
        new OperationError('backup.passkeyVerify.begin', 409, 'conflict', 'Still saving', {
          code: 'backup_passkey_saving',
        }),
      )
      .mockResolvedValueOnce(check);
    mocks.backupPasskeyKeySet.mockResolvedValue({ bringBack: { state: 'ready', setup: 'verify' } });
    mocks.prf.mockResolvedValue({ credentialId: 'cred_uni_1', output: new Uint8Array(32).fill(9) });
    mocks.confirmPasskeyBackupCheck.mockResolvedValue({ state: 'ready', setup: 'verified' });

    const registry = makeRegistry([
      {
        device: 'dev_work',
        orgId: 'org_1',
        name: 'Studio Ops',
        peerId: PEER_WORK,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
        ownAddress: 'https://work.whombat.app/',
      },
    ]);

    const { result } = renderHook(() =>
      usePasskeyMigration({ env, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.summary.boxes[0]?.status).toBe('backups_pending');

    await act(async () => {
      await result.current.verifyBackups('dev_work');
    });

    expect(mocks.prf).toHaveBeenCalledTimes(1);
    expect(mocks.backupPasskeyKeySet).toHaveBeenCalledTimes(1);
    expect(mocks.backupPasskeyVerifyBegin).toHaveBeenCalledTimes(2);
    expect(mocks.confirmPasskeyBackupCheck).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
  });

  it('fails closed when kitEnvelopes fails, uses guarded retirePasskey (never forget on failure), and hydrates linked Home boxes across reloads', async () => {
    const unified = makeOwnerPasskey('cred_uni_1');
    const deletePasskey = vi.fn().mockRejectedValue(new Error('should not call unguarded deletePasskey'));
    const retirePasskey = vi.fn().mockRejectedValue(new Error('409 kit conflict'));
    const envFailKits = {
      connector: vi.fn(() => ({})),
      control: {
        linkAccount: vi.fn(async () => ({
          plan: { state: 'active', boxes: 1 },
          boxes: [
            {
              device: 'dev_work',
              name: 'Studio Ops',
              kind: 'whombat',
              state: 'on',
              host: 'work.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
          ],
        })),
        yourKey: vi.fn(
          async (): Promise<YourKeyHint> => ({
            credentialId: 'cred_uni_1',
            ownerHandle: unified.owner.userHandle,
            rpId: HOSTED_APP_RP_ID,
            createdAt: '2026-01-01T00:00:00Z',
            appliancesCount: 1,
          }),
        ),
        passkeys: vi.fn(
          async (): Promise<Passkey[]> => [
            {
              id: 'pk_safe',
              name: 'Old Browser',
              appliance: null,
              createdAt: '2026-01-01T00:00:00Z',
              lastUsedAt: null,
              owner: null,
            },
          ],
        ),
        kitEnvelopes: vi.fn(async () => {
          throw new Error('503');
        }),
        deletePasskey,
        retirePasskey,
      },
    } as unknown as ManagedEnvironment;

    mocks.passkeysList.mockResolvedValue({
      passkeys: [
        {
          id: 'cred_uni_1',
          name: 'Unified',
          accountId: 'acc_owner',
          rpId: HOSTED_APP_RP_ID,
          ownerHandle: unified.owner.userHandle,
        },
      ],
    });
    mocks.backupStatus.mockResolvedValue({ summary: { bringBack: { state: 'none' } } });
    // Even without `homeBoxes`, a persisted PERSONAL_LIST naming a Home box hydrates it as `done` across reloads!
    const PEER_HOMEBOX = '12D3KooWHomeBoxPeer111111111111111111111111111111111';
    const recordWithHome = signOwnerPasskey(
      {
        kind: 'whombat.owner-passkey/1',
        credentialId: 'cred_uni_1',
        userHandle: unified.owner.userHandle,
        publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        revision: 2,
        appliances: [PEER_WORK, PEER_HOMEBOX],
        sealedSeed: unified.record.sealedSeed,
      },
      unified.owner.seed,
    );
    mocks.personalListGet.mockReturnValue({ record: recordWithHome, places: [] });
    mocks.readWebOwnHomeBoxes.mockReturnValue([
      {
        box: PEER_HOMEBOX,
        device: 'dev_homebox',
        name: 'Whombat Home',
        role: 'owner',
        host: 'house.whombat.app',
        addedAt: '2026-01-01T00:00:00Z',
      },
    ]);
    (envFailKits.control.linkAccount as ReturnType<typeof vi.fn>).mockResolvedValue({
      plan: { state: 'active', boxes: 2 },
      boxes: [
        {
          device: 'dev_work',
          name: 'Studio Ops',
          kind: 'whombat',
          state: 'on',
          host: 'work.whombat.app',
          lastSeenAt: Math.floor(Date.now() / 1000),
          graceEndsAt: null,
        },
        {
          device: 'dev_homebox',
          name: 'Whombat Home',
          kind: 'homebox',
          state: 'on',
          host: 'house.whombat.app',
          lastSeenAt: Math.floor(Date.now() / 1000),
          graceEndsAt: null,
        },
      ],
    });

    const registry = makeRegistry([
      {
        device: 'dev_work',
        orgId: 'org_1',
        name: 'Studio Ops',
        peerId: PEER_WORK,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
        ownAddress: 'https://work.whombat.app/',
      },
    ]);

    const { result, unmount } = renderHook(() =>
      usePasskeyMigration({ env: envFailKits, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.summary.boxes.find((b) => b.device === 'dev_homebox')?.status).toBe('done');
    expect(result.current.summary.canRemoveLegacyControl).toBe(false);
    await act(async () => {
      await result.current.removeLegacyControlPasskeys();
    });
    expect(retirePasskey).not.toHaveBeenCalled();
    expect(deletePasskey).not.toHaveBeenCalled();
    expect(mocks.forget).not.toHaveBeenCalled();
    unmount();

    // Now kitEnvelopes loads empty, but retirePasskey fails: MUST call retirePasskey (not deletePasskey) and MUST NOT call PASSKEYS.forget or show success notice!
    const envFailDelete = {
      ...envFailKits,
      control: {
        ...envFailKits.control,
        kitEnvelopes: vi.fn(async () => []),
      },
    } as unknown as ManagedEnvironment;

    const hook2 = renderHook(() =>
      usePasskeyMigration({
        env: envFailDelete,
        cloud: cloudSession,
        keyPair,
        registry,
        onNavigate: vi.fn(),
      }),
    );
    await waitFor(() => expect(hook2.result.current.loading).toBe(false));
    expect(hook2.result.current.summary.canRemoveLegacyControl).toBe(true);
    await act(async () => {
      await hook2.result.current.removeLegacyControlPasskeys();
    });
    expect(retirePasskey).toHaveBeenCalledWith('pk_safe', {
      replacementId: 'cred_uni_1',
      expectedRevision: null,
      checkedAppliances: [PEER_WORK, PEER_HOMEBOX],
    });
    expect(deletePasskey).not.toHaveBeenCalled();
    expect(mocks.forget).not.toHaveBeenCalled();
    expect(hook2.result.current.notice).toBeNull();
    expect(hook2.result.current.error).not.toBeNull();
  });

  it('offers replaceMissingKey on cancelled reuse without wiping yourKey, keeps the offer on cancel, and atomically replaces on confirmation', async () => {
    const missing = makeOwnerPasskey('cred_missing');
    const fresh = makeOwnerPasskey('cred_fresh');
    const clearYourKey = vi.fn(async () => {});
    const setYourKey = vi.fn(async () => ({
      credentialId: 'cred_fresh',
      ownerHandle: fresh.owner.userHandle,
      rpId: HOSTED_APP_RP_ID,
      createdAt: '2026-01-01T00:00:00Z',
      appliancesCount: 1,
    }));
    const env = {
      connector: vi.fn(() => ({})),
      control: {
        linkAccount: vi.fn(async () => ({
          plan: { state: 'active', boxes: 1 },
          boxes: [
            {
              device: 'dev_work',
              name: 'Studio Ops',
              kind: 'whombat',
              state: 'on',
              host: 'work.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
          ],
        })),
        yourKey: vi.fn(
          async (): Promise<YourKeyHint> => ({
            credentialId: 'cred_missing',
            ownerHandle: missing.owner.userHandle,
            rpId: HOSTED_APP_RP_ID,
            createdAt: '2026-01-01T00:00:00Z',
            appliancesCount: 1,
          }),
        ),
        clearYourKey,
        setYourKey,
        passkeys: vi.fn(async () => []),
        kitEnvelopes: vi.fn(async () => []),
      },
    } as unknown as ManagedEnvironment;

    mocks.passkeysList.mockResolvedValue({
      passkeys: [
        {
          id: 'cred_old',
          name: 'Old',
          accountId: 'acc_owner',
          rpId: 'work.whombat.app',
          ownerHandle: null,
        },
      ],
    });
    mocks.backupStatus.mockResolvedValue({ summary: { bringBack: { state: 'none' } } });
    // Browser maps missing credential NotAllowedError to PasskeyCancelled.
    mocks.linkPersonalPasskey.mockRejectedValueOnce(new PasskeyCancelled());
    // First replace attempt is cancelled: must NOT wipe `yourKey` or call `clearYourKey`.
    mocks.makePersonalPasskey.mockRejectedValueOnce(new PasskeyCancelled());
    // Second replace attempt succeeds: atomically replaces `yourKey` via `setYourKey` without `clearYourKey`.
    mocks.makePersonalPasskey.mockResolvedValueOnce({
      list: { record: fresh.record, places: [] },
      yourKeyBind: fresh.yourKeyBind,
    });

    const registry = makeRegistry([
      {
        device: 'dev_work',
        orgId: 'org_1',
        name: 'Studio Ops',
        peerId: PEER_WORK,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
        ownAddress: 'https://work.whombat.app/',
      },
    ]);

    const { result } = renderHook(() =>
      usePasskeyMigration({ env, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.summary.keyAction).toBe('reuse');
    expect(result.current.hintMissingOffer).toBe(false);

    await act(async () => {
      await result.current.linkAllConnected();
    });
    expect(clearYourKey).not.toHaveBeenCalled();
    expect(mocks.makePersonalPasskey).not.toHaveBeenCalled();
    expect(result.current.hintMissingOffer).toBe(true);

    // Cancelled replace leaves `yourKey` intact on Control and keeps the replace offer visible for retry.
    await act(async () => {
      await result.current.replaceMissingKey();
    });
    expect(clearYourKey).not.toHaveBeenCalled();
    expect(setYourKey).not.toHaveBeenCalled();
    expect(result.current.summary.targetCredentialId).toBe('cred_missing');
    expect(result.current.hintMissingOffer).toBe(true);

    // Confirmed replace creates the new passkey and atomically rebinds `yourKey` via `setYourKey`.
    await act(async () => {
      await result.current.replaceMissingKey();
    });
    expect(clearYourKey).not.toHaveBeenCalled();
    expect(mocks.makePersonalPasskey).toHaveBeenCalledTimes(2);
    expect(setYourKey).toHaveBeenCalledWith(fresh.yourKeyBind);
    expect(result.current.hintMissingOffer).toBe(false);
  });

  it('binds yourKey immediately after creating the new passkey across 2+ Whombats even if the second link touch is cancelled', async () => {
    const missing = makeOwnerPasskey('cred_missing');
    const fresh = makeOwnerPasskey('cred_fresh_multi');
    const PEER_SECOND = `12D3KooW${'4'.repeat(44)}`;
    let currentYourKey: YourKeyHint = {
      credentialId: 'cred_missing',
      ownerHandle: missing.owner.userHandle,
      rpId: HOSTED_APP_RP_ID,
      createdAt: '2026-01-01T00:00:00Z',
      appliancesCount: 2,
    };
    const setYourKey = vi.fn(async () => {
      currentYourKey = {
        credentialId: 'cred_fresh_multi',
        ownerHandle: fresh.owner.userHandle,
        rpId: HOSTED_APP_RP_ID,
        createdAt: '2026-12-10T00:00:00Z',
        appliancesCount: 1,
      };
      return currentYourKey;
    });
    const env = {
      connector: vi.fn(() => ({})),
      control: {
        linkAccount: vi.fn(async () => ({
          plan: { state: 'active', boxes: 2 },
          boxes: [
            {
              device: 'dev_work',
              name: 'Studio Ops',
              kind: 'whombat',
              state: 'on',
              host: 'work.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
            {
              device: 'dev_lab',
              name: 'Home Lab',
              kind: 'whombat',
              state: 'on',
              host: 'lab.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
          ],
        })),
        yourKey: vi.fn(async (): Promise<YourKeyHint> => currentYourKey),
        setYourKey,
        passkeys: vi.fn(async () => []),
        kitEnvelopes: vi.fn(async () => []),
      },
    } as unknown as ManagedEnvironment;

    mocks.passkeysList.mockResolvedValue({
      passkeys: [
        {
          id: 'cred_old',
          name: 'Old',
          accountId: 'acc_owner',
          rpId: 'work.whombat.app',
          ownerHandle: null,
        },
      ],
    });
    mocks.backupStatus.mockResolvedValue({ summary: { bringBack: { state: 'none' } } });
    mocks.makePersonalPasskey.mockResolvedValueOnce({
      list: { record: fresh.record, places: [] },
      yourKeyBind: fresh.yourKeyBind,
    });
    // Second touch (linking the second Whombat) is cancelled by the user.
    mocks.linkPersonalPasskey.mockRejectedValueOnce(new PasskeyCancelled());

    const registry = makeRegistry([
      {
        device: 'dev_work',
        orgId: 'org_1',
        name: 'Studio Ops',
        peerId: PEER_WORK,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
        ownAddress: 'https://work.whombat.app/',
      },
      {
        device: 'dev_lab',
        orgId: 'org_1',
        name: 'Home Lab',
        peerId: PEER_SECOND,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
        ownAddress: 'https://lab.whombat.app/',
      },
    ]);

    const { result } = renderHook(() =>
      usePasskeyMigration({ env, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.summary.targetCredentialId).toBe('cred_missing');

    await act(async () => {
      await result.current.replaceMissingKey();
    });

    // Even though touch 2 was cancelled, `yourKey` was already atomically bound to the newly created passkey
    // and the list was published, so the wizard never wedges on the old missing credential.
    expect(setYourKey).toHaveBeenCalledWith(fresh.yourKeyBind);
    expect(mocks.publishPersonalPasskeyList).toHaveBeenCalledWith(env.control, {
      record: fresh.record,
      places: [],
    });
    expect(result.current.summary.targetCredentialId).toBe('cred_fresh_multi');
    expect(result.current.hintMissingOffer).toBe(false);
  });

  it('latches legacy whombat.app peers before Step 3 overwrites PERSONAL_LIST so hidden invited boxes stay held in Step 4', async () => {
    const legacy = makeOwnerPasskey('cred_legacy_personal');
    const unified = makeOwnerPasskey('cred_uni_new');
    const hiddenInvitedPeer = `12D3KooW${'3'.repeat(44)}`;
    const legacyRecord = signOwnerPasskey(
      {
        kind: 'whombat.owner-passkey/1',
        credentialId: 'cred_legacy_personal',
        userHandle: legacy.owner.userHandle,
        publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        revision: 1,
        appliances: [PEER_WORK, hiddenInvitedPeer],
        sealedSeed: legacy.record.sealedSeed,
      },
      legacy.owner.seed,
    );
    mocks.personalListGet.mockReturnValue({ record: legacyRecord, places: [] });

    let retired = false;
    const env = {
      connector: vi.fn(() => ({})),
      control: {
        linkAccount: vi.fn(async () => ({
          plan: { state: 'active', boxes: 1 },
          boxes: [
            {
              device: 'dev_work',
              name: 'Studio Ops',
              kind: 'whombat',
              state: 'on',
              host: 'work.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
          ],
        })),
        yourKey: vi.fn(
          async (): Promise<YourKeyHint> => ({
            credentialId: 'cred_uni_new',
            ownerHandle: unified.owner.userHandle,
            rpId: HOSTED_APP_RP_ID,
            createdAt: '2026-01-01T00:00:00Z',
            appliancesCount: 1,
          }),
        ),
        passkeys: vi.fn(async () => []),
        kitEnvelopes: vi.fn(async () => []),
      },
    } as unknown as ManagedEnvironment;

    mocks.passkeysList.mockImplementation(async () => ({
      passkeys: retired
        ? [
            {
              id: 'cred_uni_new',
              name: 'Unified',
              accountId: 'acc_owner',
              rpId: HOSTED_APP_RP_ID,
              ownerHandle: unified.owner.userHandle,
            },
          ]
        : [
            {
              id: 'cred_uni_new',
              name: 'Unified',
              accountId: 'acc_owner',
              rpId: HOSTED_APP_RP_ID,
              ownerHandle: unified.owner.userHandle,
            },
            {
              id: 'cred_legacy_personal',
              name: 'Old whombat.app',
              accountId: 'acc_owner',
              rpId: 'whombat.app',
              ownerHandle: legacy.owner.userHandle,
            },
          ],
    }));
    mocks.backupStatus.mockResolvedValue({ summary: { bringBack: { state: 'none' } } });
    mocks.retireLegacy.mockImplementation(async () => {
      retired = true;
      // Simulate PERSONAL_LIST now overwritten with the unified key before refresh() runs.
      mocks.personalListGet.mockReturnValue({ record: unified.record, places: [] });
      return { removed: [{ id: 'cred_legacy_personal', rpId: 'whombat.app', name: 'Old whombat.app' }] };
    });

    const registry = makeRegistry([
      {
        device: 'dev_work',
        orgId: 'org_1',
        name: 'Studio Ops',
        peerId: PEER_WORK,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
        ownAddress: 'https://work.whombat.app/',
      },
    ]);

    const { result, unmount } = renderHook(() =>
      usePasskeyMigration({ env, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.retireLegacyOnBox('dev_work');
    });

    expect(result.current.summary.boxes[0]?.status).toBe('done');
    expect(result.current.summary.cleanup.safeToDelete.map((e) => e.domain)).not.toContain('whombat.app');
    expect(result.current.summary.cleanup.keepForNow).toContainEqual({
      domain: 'whombat.app',
      reason: 'invited_or_other_browser',
      boxNames: [],
    });

    // Reloading `/migrate` after Step 3 overwrote `PERSONAL_LIST` still holds `whombat.app` via sessionStorage latch.
    unmount();
    const reloaded = renderHook(() =>
      usePasskeyMigration({ env, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
    );
    await waitFor(() => expect(reloaded.result.current.loading).toBe(false));
    expect(reloaded.result.current.summary.cleanup.safeToDelete.map((e) => e.domain)).not.toContain(
      'whombat.app',
    );
    expect(reloaded.result.current.summary.cleanup.keepForNow).toContainEqual({
      domain: 'whombat.app',
      reason: 'invited_or_other_browser',
      boxNames: [],
    });
  });

  it('links an unlinked Whombat Home using Control host fallback without re-linking already-linked Whombats', async () => {
    const PEER_HOMEBOX = '12D3KooWHomeBoxPeer222222222222222222222222222222222';
    const unified = makeOwnerPasskey('cred_uni_home');
    const updatedRecord = signOwnerPasskey(
      {
        kind: 'whombat.owner-passkey/1',
        credentialId: 'cred_uni_home',
        userHandle: unified.owner.userHandle,
        publicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
        revision: 2,
        appliances: [PEER_WORK, PEER_HOMEBOX],
        sealedSeed: unified.record.sealedSeed,
      },
      unified.owner.seed,
    );
    // Browser local record matched by device id, with `host` missing — must fall back to Control's `b.host`.
    mocks.readWebOwnHomeBoxes.mockReturnValue([
      {
        box: PEER_HOMEBOX,
        device: 'dev_homebox',
        name: 'Whombat Home',
        fingerprint: 'ABCDE-FGHIJ-KLMNO-PQRST-UVWXY',
        handle: 'abcdefgh',
        address: null,
        ownLink: true,
        host: null,
        joined: '2026-12-10T06:00:00Z',
      },
    ]);
    mocks.personalListGet.mockReturnValue({ record: unified.record, places: [] });
    mocks.passkeysList.mockResolvedValue({
      passkeys: [
        {
          id: 'cred_uni_home',
          name: 'Your Whombats',
          accountId: 'acc_owner',
          rpId: HOSTED_APP_RP_ID,
          ownerHandle: unified.owner.userHandle,
        },
      ],
    });
    mocks.backupStatus.mockResolvedValue({ summary: { bringBack: { state: 'none' } } });
    mocks.linkPersonalPasskey.mockImplementation(async () => {
      mocks.personalListGet.mockReturnValue({ record: updatedRecord, places: [] });
      return {
        credentialId: 'cred_uni_home',
        list: { record: updatedRecord, places: [] },
        outcomes: [
          {
            appliance: PEER_HOMEBOX,
            name: 'Whombat Home',
            kind: 'linked',
            passkey: null,
            backups: 'skipped',
            homeBox: true,
          },
        ],
      };
    });

    const env = {
      connector: vi.fn(() => ({})),
      control: {
        linkAccount: vi.fn(async () => ({
          plan: { state: 'active', boxes: 2 },
          boxes: [
            {
              device: 'dev_work',
              name: 'Studio Ops',
              kind: 'whombat',
              state: 'on',
              host: 'work.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
            {
              device: 'dev_homebox',
              name: 'Whombat Home',
              kind: 'homebox',
              state: 'on',
              host: 'hallway.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
          ],
        })),
        yourKey: vi.fn(
          async (): Promise<YourKeyHint> => ({
            credentialId: 'cred_uni_home',
            ownerHandle: unified.owner.userHandle,
            rpId: HOSTED_APP_RP_ID,
            createdAt: '2026-12-10T10:00:00Z',
            appliancesCount: 1,
          }),
        ),
        passkeys: vi.fn(async () => []),
        kitEnvelopes: vi.fn(async () => []),
      },
    } as unknown as ManagedEnvironment;

    const registry = makeRegistry([
      {
        device: 'dev_work',
        orgId: 'org_1',
        name: 'Studio Ops',
        peerId: PEER_WORK,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
        ownAddress: 'https://work.whombat.app/',
      },
    ]);

    const { result } = renderHook(() =>
      usePasskeyMigration({ env, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.summary.boxes.find((b) => b.device === 'dev_homebox')?.status).toBe('open');
    expect(result.current.summary.boxes.find((b) => b.device === 'dev_work')?.status).toBe('done');

    await act(async () => {
      await result.current.linkAllConnected();
    });

    // Only the still-unlinked Whombat Home was targeted (not the already-linked Whombat), using Control's host.
    expect(mocks.linkPersonalPasskey).toHaveBeenCalledTimes(1);
    const linkArgs = mocks.linkPersonalPasskey.mock.calls[0]?.[0] as {
      targets: { appliance: string; kind?: string }[];
    };
    expect(linkArgs.targets.map((t) => t.appliance)).toEqual([PEER_HOMEBOX]);
    expect(result.current.error).toBeNull();
    expect(result.current.summary.boxes.find((b) => b.device === 'dev_homebox')?.status).toBe('done');
  });

  it('marks a refused Whombat Home as locked on refresh and surfaces link outcome errors instead of swallowing them', async () => {
    const PEER_HOMEBOX = '12D3KooWHomeBoxPeer333333333333333333333333333333333';
    const unified = makeOwnerPasskey('cred_uni_refused');
    mocks.readWebOwnHomeBoxes.mockReturnValue([
      {
        box: PEER_HOMEBOX,
        device: 'dev_homebox',
        name: 'Whombat Home',
        fingerprint: 'ABCDE-FGHIJ-KLMNO-PQRST-UVWXY',
        handle: 'abcdefgh',
        address: null,
        ownLink: true,
        host: 'hallway.whombat.app',
        joined: '2026-12-10T06:00:00Z',
      },
    ]);
    mocks.createHomeConnection.mockImplementation(({ box }: { box: string }) => ({
      box,
      state: () => ({
        phase: 'refused' as const,
        refusal: { t: 'app_refused' as const, reason: 'unknown_key' as const },
      }),
      session: () => null,
      subscribe: () => () => {},
      onLive: () => () => {},
      retry: vi.fn(),
      signInWithPasskey: vi.fn(),
      close: vi.fn(),
    }));

    const env = {
      connector: vi.fn(() => ({})),
      control: {
        linkAccount: vi.fn(async () => ({
          plan: { state: 'active', boxes: 1 },
          boxes: [
            {
              device: 'dev_homebox',
              name: 'Whombat Home',
              kind: 'homebox',
              state: 'on',
              host: 'hallway.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
          ],
        })),
        yourKey: vi.fn(
          async (): Promise<YourKeyHint> => ({
            credentialId: 'cred_uni_refused',
            ownerHandle: unified.owner.userHandle,
            rpId: HOSTED_APP_RP_ID,
            createdAt: '2026-12-10T10:00:00Z',
            appliancesCount: 1,
          }),
        ),
        passkeys: vi.fn(async () => []),
        kitEnvelopes: vi.fn(async () => []),
      },
    } as unknown as ManagedEnvironment;

    const emptyRegistry = makeRegistry([]);
    const { result, unmount } = renderHook(() =>
      usePasskeyMigration({
        env,
        cloud: cloudSession,
        keyPair,
        registry: emptyRegistry,
        onNavigate: vi.fn(),
      }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.summary.boxes.find((b) => b.device === 'dev_homebox')?.status).toBe('locked');
    unmount();

    // When the Home box opens during refresh/link but `personalPasskey.link` refuses it, an error banner must appear.
    mocks.createHomeConnection.mockImplementation(({ box }: { box: string }) => ({
      box,
      state: () => ({
        phase: 'open' as const,
        you: { person: 'hp_1', name: 'Mara', role: 'owner' as const },
        route: 'own_link' as const,
        api: { major: 2, minor: 6 },
        reach: null,
      }),
      session: () => ({
        call: vi.fn(),
        passkeyContext: () => ({ homeBoxPeerId: box, appPeerId: '12D3KooWHomeAppKey', nonce: 'n1' }),
      }),
      subscribe: () => () => {},
      onLive: () => () => {},
      retry: vi.fn(),
      signInWithPasskey: vi.fn(),
      close: vi.fn(),
    }));
    mocks.linkPersonalPasskey.mockResolvedValueOnce({
      credentialId: 'cred_uni_refused',
      list: { record: unified.record, places: [] },
      outcomes: [
        { appliance: PEER_HOMEBOX, name: 'Whombat Home', kind: 'refused', reason: 'invalid', homeBox: true },
      ],
    });

    const hook2 = renderHook(() =>
      usePasskeyMigration({
        env,
        cloud: cloudSession,
        keyPair,
        registry: emptyRegistry,
        onNavigate: vi.fn(),
      }),
    );
    await waitFor(() => expect(hook2.result.current.loading).toBe(false));
    expect(hook2.result.current.summary.boxes.find((b) => b.device === 'dev_homebox')?.status).toBe('open');

    await act(async () => {
      await hook2.result.current.linkAllConnected();
    });
    expect(hook2.result.current.error).not.toBeNull();
    expect(hook2.result.current.summary.boxes.find((b) => b.device === 'dev_homebox')?.status).toBe('open');
  });

  it('surfaces backup-specific error text instead of a generic failure when backup_passkey_saving persists or no remote backups exist', async () => {
    const unified = makeOwnerPasskey('cred_uni_1');
    const env = {
      connector: vi.fn(() => ({})),
      control: {
        linkAccount: vi.fn(async () => ({
          plan: { state: 'active', boxes: 1 },
          boxes: [
            {
              device: 'dev_work',
              name: 'Cybex BV',
              kind: 'whombat',
              state: 'on',
              host: 'work.whombat.app',
              lastSeenAt: Math.floor(Date.now() / 1000),
              graceEndsAt: null,
            },
          ],
        })),
        yourKey: vi.fn(
          async (): Promise<YourKeyHint> => ({
            credentialId: 'cred_uni_1',
            ownerHandle: unified.owner.userHandle,
            rpId: HOSTED_APP_RP_ID,
            createdAt: '2026-01-01T00:00:00Z',
            appliancesCount: 1,
          }),
        ),
        passkeys: vi.fn(async () => []),
        kitEnvelopes: vi.fn(async () => []),
      },
    } as unknown as ManagedEnvironment;

    mocks.passkeysList.mockResolvedValue({
      passkeys: [
        {
          id: 'cred_uni_1',
          name: 'Unified',
          accountId: 'acc_owner',
          rpId: HOSTED_APP_RP_ID,
          ownerHandle: unified.owner.userHandle,
        },
        {
          id: 'cred_old_personal',
          name: 'Old whombat.app',
          accountId: 'acc_owner',
          rpId: 'whombat.app',
          ownerHandle: 'wo1:old',
        },
      ],
    });
    // Case 1: box has NO remote backups (`bringBack.state = 'none'`), yet an older box runtime rejects `retireLegacy`
    // with `backup_not_verified`: do NOT flip into an impossible `backups_pending` loop; show the update message.
    mocks.backupStatus.mockResolvedValue({ summary: { bringBack: { state: 'none', setup: 'saving' } } });
    mocks.retireLegacy.mockRejectedValueOnce(
      new OperationError('personalPasskey.retireLegacy', 409, 'conflict', 'Verify first', {
        code: 'backup_not_verified',
      }),
    );

    const registry = makeRegistry([
      {
        device: 'dev_work',
        orgId: 'org_1',
        name: 'Cybex BV',
        peerId: PEER_WORK,
        pinSource: 'claim',
        enrolled: true,
        kitPending: false,
        ownAddress: 'https://work.whombat.app/',
      },
    ]);

    const { result } = renderHook(() =>
      usePasskeyMigration({ env, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
    );
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.summary.boxes[0]?.status).toBe('ready_to_retire');

    await act(async () => {
      await result.current.retireLegacyOnBox('dev_work');
    });
    expect(result.current.summary.boxes[0]?.status).toBe('ready_to_retire');
    expect(result.current.error).toBe(unifiedWords('en').migration.boxStatusUpdate);

    // Case 2: box HAS remote backups, `verifyBackups` arms the key, and `verifyBegin` still reports
    // `backup_passkey_saving`: show the clear "still saving" backup message instead of "That didn't work".
    mocks.backupStatus.mockResolvedValue({ summary: { bringBack: { state: 'ready', setup: 'verify' } } });
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.summary.boxes[0]?.status).toBe('backups_pending');

    mocks.backupPasskeyVerifyBegin.mockRejectedValue(
      new OperationError('backup.passkeyKey.verifyBegin', 409, 'conflict', 'Still saving', {
        code: 'backup_passkey_saving',
      }),
    );
    mocks.backupPasskeyKeySet.mockResolvedValueOnce({ bringBack: { state: 'ready', setup: 'saving' } });
    mocks.prf.mockResolvedValueOnce({ credentialId: 'cred_uni_1', output: new Uint8Array(32).fill(4) });

    await act(async () => {
      await result.current.verifyBackups('dev_work');
    });
    expect(result.current.error).toBe(backupPasskeyText('en').saving);

    // Case 3: if `backupPasskeyKeySet` reports `state: 'none'` (no remote backups), skip the second `verifyBegin`
    // and show the update message instead of falling into `backup_passkey_saving`.
    mocks.backupPasskeyVerifyBegin.mockClear();
    mocks.backupPasskeyVerifyBegin.mockRejectedValueOnce(
      new OperationError('backup.passkeyKey.verifyBegin', 409, 'conflict', 'Still saving', {
        code: 'backup_passkey_saving',
      }),
    );
    mocks.backupPasskeyKeySet.mockResolvedValueOnce({ bringBack: { state: 'none', setup: 'saving' } });
    mocks.prf.mockResolvedValueOnce({ credentialId: 'cred_uni_1', output: new Uint8Array(32).fill(5) });

    await act(async () => {
      await result.current.verifyBackups('dev_work');
    });
    expect(mocks.backupPasskeyVerifyBegin).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBe(unifiedWords('en').migration.boxStatusUpdate);
  });

  it('probes the old address door and skips the handoff popup when it is closed', async () => {
    expect(
      await probeOwnAddressOpen(
        'open.whombat.app',
        vi.fn(async () => ({ ok: true }) as Response),
      ),
    ).toBe(true);
    expect(
      await probeOwnAddressOpen(
        'closed.whombat.app',
        vi.fn(async () => ({ ok: false, status: 403 }) as Response),
      ),
    ).toBe(false);
    expect(
      await probeOwnAddressOpen(
        'closed.whombat.app',
        vi.fn(async () => {
          throw new TypeError('CORS blocked');
        }),
      ),
    ).toBe(false);

    const fetchMock = vi.fn(async () => ({ ok: false, status: 403 }) as Response);
    vi.stubGlobal('fetch', fetchMock);
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    try {
      const env = {
        connector: vi.fn(),
        control: {
          linkAccount: vi.fn(async () => ({
            account: { accountId: ACCOUNT_ID, email: 'mara@example.com' },
            plan: { state: 'active', boxes: 1 },
            boxes: [
              {
                device: 'dev_closed',
                name: 'Home',
                host: 'home.whombat.app',
                peerId: PEER_WORK,
                state: 'on',
              },
            ],
          })),
          yourKey: vi.fn(async () => null),
          passkeys: vi.fn(async () => []),
          kitEnvelopes: vi.fn(async () => []),
        },
      } as unknown as ManagedEnvironment;
      const registry = makeRegistry([]);

      const { result } = renderHook(() =>
        usePasskeyMigration({ env, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
      );
      await waitFor(() => expect(result.current.loading).toBe(false));
      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith('https://home.whombat.app/v1/direct', expect.any(Object)),
      );

      await act(async () => {
        await result.current.connectBoxViaBridge('dev_closed');
      });
      expect(openSpy).not.toHaveBeenCalled();
      expect(result.current.inlineEnroll).toEqual({
        kind: 'open-need-pin',
        host: 'home.whombat.app',
        way: 'screen',
      });
      expect(result.current.error).toBeNull();
    } finally {
      openSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('switches to inline enrollment immediately when a handoff popup redirects back to app.whombat.com', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    const fakePopup = {
      closed: false,
      location: { href: `${window.location.origin}/`, origin: window.location.origin },
      close: vi.fn(),
    };
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakePopup as unknown as Window);
    try {
      const env = {
        connector: vi.fn(),
        control: {
          linkAccount: vi.fn(async () => ({
            account: { accountId: ACCOUNT_ID, email: 'mara@example.com' },
            plan: { state: 'active', boxes: 1 },
            boxes: [
              {
                device: 'dev_redir',
                name: 'Home',
                host: 'home.whombat.app',
                peerId: PEER_WORK,
                state: 'on',
              },
            ],
          })),
          yourKey: vi.fn(async () => null),
          passkeys: vi.fn(async () => []),
          kitEnvelopes: vi.fn(async () => []),
        },
      } as unknown as ManagedEnvironment;
      const registry = makeRegistry([]);

      const { result } = renderHook(() =>
        usePasskeyMigration({ env, cloud: cloudSession, keyPair, registry, onNavigate: vi.fn() }),
      );
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(result.current.loading).toBe(false);

      let connectPromise: Promise<void> | null = null;
      act(() => {
        connectPromise = result.current.connectBoxViaBridge('dev_redir');
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
        await connectPromise;
      });
      expect(fakePopup.close).toHaveBeenCalled();
      expect(result.current.inlineEnroll).toEqual({
        kind: 'open-need-pin',
        host: 'home.whombat.app',
        way: 'screen',
      });
      expect(result.current.error).toBeNull();
    } finally {
      openSpy.mockRestore();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
