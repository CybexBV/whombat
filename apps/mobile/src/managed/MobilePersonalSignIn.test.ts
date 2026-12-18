/**
 * Mobile one-touch discoverable passkey unlock (`MobilePersonalSignIn.ts`):
 * - Uses pure discoverable `app.whombat.com` assertion (no `allowCredentialIds` filter so 1Password/iCloud/GPM work).
 * - Falls back once to `whombat.app` only on `personalPasskeyNoneHere`, never on `PasskeyCancelled`.
 * - Reconciles Link device IDs, holds backup keys, and separates Home boxes from the Whombats registry.
 * - Asks only for the Whombat app's boxes, and opens no home: those are the Home app's.
 */
import {
  type ApplianceRegistry,
  type KnownAppliance,
  type LinkedBox,
  PasskeyCancelled,
  PasskeyError,
  type PersonalSignIn,
  PinConflictError,
} from '@whombat/client/managed';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EndpointKey, ManagedEnvironment } from './env';

const { signInMock, putListMock, holdBackupMock } = vi.hoisted(() => ({
  signInMock: vi.fn(),
  putListMock: vi.fn(),
  holdBackupMock: vi.fn(),
}));

vi.mock('@whombat/client/managed', async (orig) => {
  const actual = await orig<typeof import('@whombat/client/managed')>();
  return {
    ...actual,
    signInWithPersonalPasskey: signInMock,
    holdBackupKey: holdBackupMock,
  };
});

vi.mock('./passkeyEnv', () => ({
  PASSKEYS: {
    get: vi.fn(),
    create: vi.fn(),
    prf: vi.fn(),
  },
  PERSONAL_LIST: {
    get: () => null,
    put: putListMock,
    unlinked: () => [],
  },
}));

vi.mock('./enrollSession', () => ({
  openEnrollSession: vi.fn(),
}));

vi.mock('./env', () => ({
  PHONE_PLATFORM: 'ios',
  phoneLabel: () => 'iPhone',
}));

import { keepMobilePersonalSignedIn, openAllWithMobilePasskey } from './MobilePersonalSignIn';

function makeRegistry(initial: KnownAppliance[] = []): ApplianceRegistry {
  const map = new Map(initial.map((k) => [k.device, k]));
  let last: string | null = null;
  return {
    list: () => [...map.values()],
    get: (d) => map.get(d),
    put: (a) => {
      map.set(a.device, a);
    },
    remove: (d) => {
      map.delete(d);
    },
    lastUsed: () => last,
    setLastUsed: (d) => {
      last = d;
    },
    clear: () => {
      map.clear();
      last = null;
    },
    saved: () => true,
  };
}

const fakeEnv = {
  control: {},
} as unknown as ManagedEnvironment;

const fakeKeyPair = {
  peerId: '12D3KooWPhone1',
  fingerprint: 'ABCD-1234',
  identity: { peerId: '12D3KooWPhone1', privateKey: new Uint8Array(32), publicKey: new Uint8Array(32) },
} as unknown as EndpointKey;

const sampleResult = (): PersonalSignIn =>
  ({
    list: {
      record: {
        kind: 'whombat.owner-passkey/1',
        credentialId: 'cred_unified',
        userHandle: 'wo1:owner',
        publicKey: 'pub',
        revision: 2,
        appliances: ['12D3KooWBox1'],
        sealedSeed: 'seed',
        signature: 'sig',
      },
      places: [],
    },
    outcomes: [
      {
        appliance: '12D3KooWBox1',
        host: 'work.whombat.app',
        kind: 'open',
        enrolled: {
          accountId: 'acc_1',
          name: 'Alex',
          endpoint: { endpointId: 'ep_1', revocation: 'none' },
          authzGeneration: 1,
        },
        backupKey: { credentialId: 'cred_unified', salt: 'salt', key: 'key' },
      },
      {
        appliance: '12D3KooWHome1',
        host: 'linden.whombat.app',
        kind: 'open',
        enrolled: null,
        backupKey: null,
        homeBox: true,
      },
    ],
  }) as unknown as PersonalSignIn;

const linkBoxes: LinkedBox[] = [
  {
    device: 'wb-work-1',
    name: 'Work',
    state: 'on',
    since: 1,
    graceEndsAt: null,
    label: 'work',
    host: 'work.whombat.app',
    lastSeenAt: 10,
  },
];

beforeEach(() => {
  vi.resetAllMocks();
});

describe('openAllWithMobilePasskey', () => {
  it('calls signInWithPersonalPasskey with pure discoverable app.whombat.com (no allowCredentialIds)', async () => {
    signInMock.mockResolvedValueOnce(sampleResult());
    const registry = makeRegistry();
    const { kept } = await openAllWithMobilePasskey({
      env: fakeEnv,
      keyPair: fakeKeyPair,
      registry,
      orgId: 'org_1',
      linkBoxes,
      locale: 'en',
    });

    expect(signInMock).toHaveBeenCalledTimes(1);
    const [, opts] = signInMock.mock.calls[0] as [unknown, Record<string, unknown>];
    expect(opts).toEqual({ rpId: 'app.whombat.com' });
    expect('allowCredentialIds' in opts).toBe(false);

    // Reconciled Link device ID + backup key held + Home box kept separate
    expect(kept.opened).toEqual(['wb-work-1']);
    expect(kept.homes).toEqual(['12D3KooWHome1']);
    expect(kept.open).toBe('wb-work-1');
    expect(kept.needsResult).toBe(false);
    expect(registry.get('wb-work-1')).toMatchObject({
      device: 'wb-work-1',
      peerId: '12D3KooWBox1',
      name: 'Work',
      enrolled: true,
      ownAddress: 'https://work.whombat.app/',
    });
    expect(registry.get('12D3KooWHome1')).toBeUndefined();
    expect(putListMock).toHaveBeenCalledTimes(1);
    // The signed list is kept as it came, homes and all, so the Home app's boxes stay on it.
    expect(putListMock).toHaveBeenCalledWith(sampleResult().list);
    expect(holdBackupMock).toHaveBeenCalledWith('wb-work-1', {
      credentialId: 'cred_unified',
      salt: 'salt',
      key: 'key',
    });
  });

  it('asks for the Whombat app’s boxes only, names the Whombats it knows, and opens no home', async () => {
    signInMock.mockResolvedValueOnce(sampleResult());
    const known = {
      device: 'wb-known',
      orgId: 'org_1',
      name: 'Known',
      peerId: '12D3KooWKnown',
      pinSource: 'passkey',
      enrolled: true,
      kitPending: false,
    } as KnownAppliance;
    const pinned = { ...known, device: 'wb-pinned', peerId: '12D3KooWPinned', enrolled: false };
    await openAllWithMobilePasskey({
      env: fakeEnv,
      keyPair: fakeKeyPair,
      registry: makeRegistry([known, pinned]),
      orgId: 'org_1',
      linkBoxes,
      locale: 'en',
    });
    const [deps] = signInMock.mock.calls[0] as [Record<string, unknown>];
    expect(deps.scope).toEqual({ app: 'whombat' });
    expect(deps.whombats).toEqual(['12D3KooWKnown']);
    expect(deps.home).toBeUndefined();
    expect(deps.endpoint).toMatchObject({ peerId: '12D3KooWPhone1' });
  });

  it('shows and counts only the Whombats: a home that didn’t open asks nothing of this app', () => {
    const res = sampleResult();
    res.outcomes.push({
      appliance: '12D3KooWHome2',
      host: 'birch.whombat.app',
      kind: 'offline',
      reason: 'unreachable',
      homeBox: true,
    } as PersonalSignIn['outcomes'][number]);
    const kept = keepMobilePersonalSignedIn(makeRegistry(), 'org_1', res, linkBoxes);
    expect(kept.needsResult).toBe(false);
    expect(kept.outcomes.map((o) => o.appliance)).toEqual(['12D3KooWBox1']);
  });

  it('falls back once to whombat.app only when no app.whombat.com passkey exists', async () => {
    signInMock.mockRejectedValueOnce(new PasskeyError('none')).mockResolvedValueOnce(sampleResult());
    const registry = makeRegistry();

    await openAllWithMobilePasskey({
      env: fakeEnv,
      keyPair: fakeKeyPair,
      registry,
      orgId: 'org_1',
      linkBoxes,
      locale: 'en',
    });

    expect(signInMock).toHaveBeenCalledTimes(2);
    expect(signInMock.mock.calls[0]?.[1]).toEqual({ rpId: 'app.whombat.com' });
    expect(signInMock.mock.calls[1]?.[1]).toEqual({ rpId: 'whombat.app' });
  });

  it('does not fall back on network/box errors, and keeps cancel silent when whombat.app has no key', async () => {
    signInMock.mockRejectedValueOnce(new PasskeyError('unreachable'));
    await expect(
      openAllWithMobilePasskey({
        env: fakeEnv,
        keyPair: fakeKeyPair,
        registry: makeRegistry(),
        orgId: 'org_1',
        linkBoxes,
      }),
    ).rejects.toMatchObject({ code: 'unreachable' });
    expect(signInMock).toHaveBeenCalledTimes(1);

    signInMock.mockReset();
    signInMock.mockRejectedValueOnce(new PasskeyCancelled()).mockRejectedValueOnce(new PasskeyError('none'));
    await expect(
      openAllWithMobilePasskey({
        env: fakeEnv,
        keyPair: fakeKeyPair,
        registry: makeRegistry(),
        orgId: 'org_1',
        linkBoxes,
      }),
    ).rejects.toBeInstanceOf(PasskeyCancelled);
  });

  it('sets needsResult when any box in the list did not open', () => {
    const res = sampleResult();
    res.outcomes.push({
      appliance: '12D3KooWOffline',
      host: 'away.whombat.app',
      kind: 'offline',
      reason: 'unreachable',
    });
    const kept = keepMobilePersonalSignedIn(makeRegistry(), 'org_1', res, linkBoxes);
    expect(kept.needsResult).toBe(true);
  });

  it('surfaces a pinned identity conflict instead of swallowing it', () => {
    const res = sampleResult();
    const first = res.outcomes[0];
    if (!first) throw new Error('missing sample outcome');
    res.outcomes = [first];
    const registry = makeRegistry();
    registry.put = () => {
      throw new PinConflictError('wb-work-1', '12D3KooWOld', '12D3KooWBox1');
    };
    const kept = keepMobilePersonalSignedIn(registry, 'org_1', res, linkBoxes);
    expect(kept.opened).toEqual([]);
    expect(kept.needsResult).toBe(true);
    expect(kept.pinConflicts).toEqual([
      { device: 'wb-work-1', appliance: '12D3KooWBox1', host: 'work.whombat.app' },
    ]);
    expect(kept.outcomes[0]).toMatchObject({ kind: 'refused' });
  });
});
