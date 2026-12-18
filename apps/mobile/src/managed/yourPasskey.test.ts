/** Your passkey on the phone (docs/app/decisions/one-passkey.md): what a sign-in keeps and says, what still lacks it. */
import {
  type ControlApi,
  ControlError,
  createRegistry,
  PasskeyCancelled,
  PasskeyError,
  type PasskeyPlatform,
  PersonalPasskeyListMissing,
  type PersonalSignInOutcome,
  personalPasskeyWords,
  type SyncStorage,
} from '@whombat/client/managed';
import { OperationError } from '@whombat/client/session';
import { base64urlEncode } from '@whombat/protocol';
import {
  HOSTED_APP_RP_ID,
  newPasskeyOwner,
  PERSONAL_PASSKEY_RP_ID,
  passkeyEnrollChallengeBase64url,
  sealPasskeyOwner,
  signOwnerPasskey,
} from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { COMMUNITY_ORG } from './community';
import {
  createPersonalNudgeMemory,
  enrollWaysFor,
  keepSignedIn,
  missingPasskey,
  nameUnnamedWhombats,
  ownAddressOf,
  personalNeedsResult,
  personalOutcomeRows,
  personalPasskeyHere,
  personalSignInSummary,
  phonePersonalProblem,
  refreshPersonalAddresses,
  signedInRecord,
  yourPasskeyText,
} from './yourPasskey';

/** A PeerId of the right form for a name (as the client's fake sessions make them). */
function peer(name: string): string {
  const base58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let body = '';
  for (let i = 0; body.length < 44; i++) body += base58[(name.charCodeAt(i % name.length) * (i + 7)) % 58];
  return `12D3KooW${body}`;
}

const HOME = peer('home');
const CABIN = peer('cabin');
const SHED = peer('shed');

function memoryStorage(): SyncStorage {
  const data = new Map<string, string>();
  return {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const open = (appliance: string, host: string | null, accountId = 'acc_mara'): PersonalSignInOutcome => ({
  appliance,
  host,
  kind: 'open',
  enrolled: {
    accountId,
    name: 'Mara',
    endpoint: {} as never,
    authzGeneration: 1,
  } as never,
  backupKey: null,
});

function listOf(appliances: string[]) {
  const owner = newPasskeyOwner();
  const prf = new Uint8Array(32).fill(7);
  const credentialId = 'Y3JlZGVudGlhbC1wZXJzb25hbA';
  const record = signOwnerPasskey(
    {
      kind: 'whombat.owner-passkey/1',
      credentialId,
      userHandle: owner.userHandle,
      publicKey: base64urlEncode(new Uint8Array([1, 2, 3])),
      revision: 1,
      appliances,
      sealedSeed: sealPasskeyOwner(owner.seed, prf, credentialId),
    },
    owner.seed,
  );
  return { record, places: [] };
}

describe('where a Whombat of the list answers', () => {
  it('is its own address only: your passkey works nowhere else', () => {
    expect(ownAddressOf('home.whombat.app')).toBe('https://home.whombat.app/');
    expect(ownAddressOf('Cabin.Box.Whombat.App')).toBe('https://cabin.box.whombat.app/');
    expect(ownAddressOf('home.tail1234.ts.net')).toBeNull();
    expect(ownAddressOf('192.168.1.20')).toBeNull();
    expect(ownAddressOf(null)).toBeNull();
  });

  it('can use your passkey only on a Whombat whose kept address is an own address', () => {
    expect(personalPasskeyHere('https://home.whombat.app/')).toBe(true);
    expect(personalPasskeyHere('https://home.whombat.app')).toBe(true);
    expect(personalPasskeyHere('https://home.whombat.app/x')).toBe(false);
    expect(personalPasskeyHere('https://home.tail1234.ts.net/')).toBe(false);
    expect(personalPasskeyHere(null)).toBe(false);
  });

  it('takes control’s hint first, then what this phone kept; with neither only the open route is left', () => {
    const kept = { ownAddress: 'https://old.whombat.app/', direct: null };
    expect(enrollWaysFor('home.whombat.app', kept)).toEqual({
      own: 'https://home.whombat.app/',
      direct: null,
    });
    expect(enrollWaysFor(null, kept)).toEqual({ own: 'https://old.whombat.app/', direct: null });
    // A hint that isn't an own address is no way in (the PeerId is the list's whatever it says).
    expect(enrollWaysFor('evil.example.com', undefined)).toEqual({ own: null, direct: null });
    expect(enrollWaysFor(null, undefined)).toEqual({ own: null, direct: null });
  });
});

describe('what a sign-in with your passkey keeps', () => {
  it('keeps each Whombat it opened as one this phone joined, pinned from the list, at its own address', () => {
    expect(signedInRecord(open(HOME, 'home.whombat.app') as never, undefined)).toEqual({
      device: HOME,
      orgId: COMMUNITY_ORG,
      name: null,
      peerId: HOME,
      pinSource: 'passkey',
      enrolled: true,
      kitPending: false,
      accountId: 'acc_mara',
      ownAddress: 'https://home.whombat.app/',
    });
  });

  it('keeps what the phone knew (its name, its ways, an earlier pin’s source)', () => {
    const known = {
      device: CABIN,
      orgId: COMMUNITY_ORG,
      name: 'Cabin',
      peerId: CABIN,
      pinSource: 'add-link' as const,
      enrolled: false,
      kitPending: false,
      direct: { port: 4480, lan: ['10.100.0.7'], tailscale: null, routes: [] },
    };
    const record = signedInRecord({ ...(open(CABIN, null) as object), enrolled: null } as never, known);
    expect(record).toMatchObject({
      name: 'Cabin',
      pinSource: 'add-link',
      enrolled: true,
      direct: known.direct,
    });
    expect(record.ownAddress).toBeUndefined();
  });

  it('asks each Whombat a sign-in kept without a name for it, once, and leaves one that doesn’t answer for later', async () => {
    const registry = createRegistry('community', memoryStorage());
    for (const [p, host] of [
      [HOME, 'home.whombat.app'],
      [CABIN, 'cabin.whombat.app'],
      [SHED, 'shed.whombat.app'],
    ] as const)
      registry.put(signedInRecord(open(p, host) as never, undefined));
    const asked: string[] = [];
    const closed: string[] = [];
    const session = (device: string) =>
      ({ connect: () => asked.push(device), close: () => closed.push(device) }) as never;
    const named = await nameUnnamedWhombats(registry, session, {
      except: HOME,
      read: async () => {
        const device = asked[asked.length - 1];
        if (device === SHED) throw new Error('not reached');
        return device === CABIN ? 'Cabin' : null;
      },
    });
    expect(named).toEqual([CABIN]);
    expect(registry.get(CABIN)?.name).toBe('Cabin');
    expect(registry.get(SHED)?.name).toBeNull();
    expect(asked).not.toContain(HOME);
    expect(closed.sort()).toEqual([CABIN, SHED].sort());
    // Named once: not asked again.
    asked.length = 0;
    await nameUnnamedWhombats(registry, session, { except: HOME, read: async () => null });
    expect(asked).toEqual([SHED]);
  });

  it('writes only the Whombats that opened, and opens the one used last among them', () => {
    const registry = createRegistry('community', memoryStorage());
    registry.put(signedInRecord(open(CABIN, 'cabin.whombat.app') as never, undefined));
    registry.setLastUsed(CABIN);
    const kept = keepSignedIn(registry, {
      outcomes: [
        open(HOME, 'home.whombat.app'),
        open(CABIN, 'cabin.whombat.app'),
        { appliance: SHED, host: 'shed.whombat.app', kind: 'offline', reason: 'unreachable' },
      ],
    });
    expect(kept).toEqual({ opened: [HOME, CABIN], open: CABIN, homes: [] });
    expect(registry.get(SHED)).toBeUndefined();
    expect(registry.get(HOME)?.enrolled).toBe(true);
  });

  it('opens the list’s first when the last used isn’t among them, and none when nothing opened', () => {
    const registry = createRegistry('community', memoryStorage());
    expect(keepSignedIn(registry, { outcomes: [open(SHED, null), open(HOME, null)] }).open).toBe(SHED);
    const none = createRegistry('community', memoryStorage());
    expect(
      keepSignedIn(none, {
        outcomes: [{ appliance: HOME, host: null, kind: 'refused', reason: 'invalid' }],
      }),
    ).toEqual({ opened: [], open: null, homes: [] });
  });

  it('never changes a pin: a record of that id pinned to another identity stays as it was', () => {
    const registry = createRegistry('community', memoryStorage());
    registry.put({ ...signedInRecord(open(HOME, null) as never, undefined), peerId: CABIN, enrolled: false });
    expect(keepSignedIn(registry, { outcomes: [open(HOME, 'home.whombat.app')] })).toEqual({
      opened: [],
      open: null,
      homes: [],
    });
    expect(registry.get(HOME)).toMatchObject({ peerId: CABIN, enrolled: false });
  });

  it('keeps a Home box it opened out of the Whombats, and answers it apart', () => {
    const registry = createRegistry('community', memoryStorage());
    const home: PersonalSignInOutcome = {
      appliance: SHED,
      host: 'shed.whombat.app',
      kind: 'open',
      enrolled: null,
      backupKey: null,
      homeBox: true,
      homeName: 'Linden Lane',
    };
    expect(keepSignedIn(registry, { outcomes: [home, open(HOME, 'home.whombat.app')] })).toEqual({
      opened: [HOME],
      open: HOME,
      homes: [SHED],
    });
    expect(registry.get(SHED)).toBeUndefined();
    expect(keepSignedIn(createRegistry('community', memoryStorage()), { outcomes: [home] })).toEqual({
      opened: [],
      open: null,
      homes: [SHED],
    });
  });
});

describe('how it went, per Whombat', () => {
  const outcomes: PersonalSignInOutcome[] = [
    open(HOME, 'home.whombat.app'),
    { appliance: CABIN, host: 'cabin.whombat.app', kind: 'offline', reason: 'unreachable' },
    { appliance: SHED, host: null, kind: 'refused', reason: 'invalid' },
  ];

  it('names each one (the phone’s name, its address, or “A Whombat”) and says what happened', () => {
    const w = yourPasskeyText('en');
    const rows = personalOutcomeRows(outcomes, (a) => (a === HOME ? 'Home' : null), 'en');
    expect(rows.map((r) => [r.name, r.state, r.text])).toEqual([
      ['Home', 'open', w.state.open],
      ['cabin.whombat.app', 'offline', w.state.offline],
      [w.unnamed, 'refused', w.state.refused],
    ]);
  });

  it('names a Home box as it said its name', () => {
    const rows = personalOutcomeRows(
      [{ appliance: SHED, host: null, kind: 'open', homeName: 'Linden Lane' }],
      () => null,
      'en',
    );
    expect(rows[0]?.name).toBe('Linden Lane');
  });

  it('says how many opened; all open goes straight in, anything else shows the rows', () => {
    expect(personalSignInSummary(outcomes, 'en')).toEqual({
      title: yourPasskeyText('en').doneTitle,
      text: personalPasskeyWords('en').done.opened(1),
      opened: 1,
    });
    expect(personalSignInSummary([outcomes[1] as PersonalSignInOutcome], 'en')).toMatchObject({
      title: yourPasskeyText('en').noneTitle,
      opened: 0,
    });
    expect(personalNeedsResult(outcomes)).toBe(true);
    expect(personalNeedsResult([open(HOME, null)])).toBe(false);
    expect(personalNeedsResult([])).toBe(true);
  });
});

describe('what failed, in the phone’s words', () => {
  it('says a Whombat without its own address, a phone that can’t, and nothing for a dismissed prompt', () => {
    const w = yourPasskeyText('en');
    const noAddress = new OperationError(
      'personalPasskey.begin',
      409,
      'own_address_unavailable',
      'No own address.',
    );
    expect(phonePersonalProblem(noAddress, 'en')).toBe(w.noAddress);
    expect(phonePersonalProblem(new PasskeyError('unsupported'), 'en')).toBe(w.unsupported);
    expect(phonePersonalProblem(new PasskeyCancelled(), 'en')).toBeNull();
    expect(phonePersonalProblem(new PersonalPasskeyListMissing(), 'en')).toBe(
      personalPasskeyWords('en').errors.noList,
    );
  });
});

describe('which Whombats still lack it', () => {
  const known = [
    { device: 'd-home', peerId: HOME, enrolled: true },
    { device: 'd-cabin', peerId: CABIN, enrolled: true },
    { device: 'd-shed', peerId: SHED, enrolled: false },
    { device: 'd-cabin-2', peerId: CABIN, enrolled: true },
  ];

  it('are those this phone is in that the list doesn’t name, besides this one, each once', () => {
    expect(missingPasskey(known, listOf([HOME]), HOME).map((k) => k.device)).toEqual(['d-cabin']);
    expect(missingPasskey(known, listOf([HOME, CABIN]), HOME)).toEqual([]);
    // One the list names whose link didn’t go through is included.
    expect(missingPasskey(known, listOf([HOME, CABIN]), HOME, [CABIN]).map((k) => k.device)).toEqual([
      'd-cabin',
    ]);
    // None while the phone keeps no list: it is set up here first.
    expect(missingPasskey(known, null, HOME)).toEqual([]);
  });
});

describe('“Use your passkey here too”, put off', () => {
  it('stays off for that Whombat and phone key only', () => {
    const memory = createPersonalNudgeMemory(memoryStorage());
    expect(memory.shows(HOME, 'key-1')).toBe(true);
    memory.later(HOME, 'key-1');
    expect(memory.shows(HOME, 'key-1')).toBe(false);
    expect(memory.shows(HOME, 'key-2')).toBe(true);
    expect(memory.shows(CABIN, 'key-1')).toBe(true);
  });

  it('shows the line when storage fails, and a write that fails changes nothing', () => {
    const broken: SyncStorage = {
      getItem: () => {
        throw new Error('locked');
      },
      setItem: () => {
        throw new Error('locked');
      },
      removeItem: () => {},
    };
    const memory = createPersonalNudgeMemory(broken);
    memory.later(HOME, 'key-1');
    expect(memory.shows(HOME, 'key-1')).toBe(true);
  });
});

describe('refreshing saved addresses with your passkey', () => {
  function fakeControlAndPlatform(
    appliances: string[],
    places: { appliance: string; host: string | null }[],
    options: { rejectHosted?: boolean } = {},
  ) {
    const list = { ...listOf(appliances), places };
    const askedRps: string[] = [];
    const control = {
      personalPasskeyOptions: vi.fn(async (endpoint: string, rpId?: string) => {
        const chosen = rpId ?? PERSONAL_PASSKEY_RP_ID;
        const nonce = 'a'.repeat(64);
        askedRps.push(chosen);
        return {
          challengeId: `ch-${chosen}`,
          nonce,
          options: {
            challenge: passkeyEnrollChallengeBase64url({ nonce, endpoint }),
            rpId: chosen,
          },
        };
      }),
      personalPasskeyVerify: vi.fn(async (challengeId: string) => {
        if (options.rejectHosted && challengeId === `ch-${HOSTED_APP_RP_ID}`) {
          throw new ControlError('not_found', 'unknown', {}, 'passkey_unknown');
        }
        return { list };
      }),
    } as unknown as ControlApi;
    const platform: PasskeyPlatform = {
      isAvailable: async () => true,
      supportsConditional: async () => false,
      create: vi.fn(),
      get: vi.fn(async () => ({
        id: list.record.credentialId,
        rawId: list.record.credentialId,
        type: 'public-key' as const,
        response: {
          clientDataJSON: 'e30',
          authenticatorData: 'AA',
          signature: 'AA',
          userHandle: list.record.userHandle,
        },
        clientExtensionResults: {},
      })),
    };
    return { control, platform, askedRps, list };
  }

  it('falls back from app.whombat.com to whombat.app and updates only enrolled boxes', async () => {
    const registry = createRegistry('community', memoryStorage());
    registry.put(signedInRecord(open(HOME, 'old-name.whombat.app') as never, undefined));
    const { control, platform, askedRps } = fakeControlAndPlatform(
      [HOME, CABIN],
      [
        { appliance: HOME, host: 'new-name.whombat.app' },
        { appliance: CABIN, host: 'cabin.whombat.app' },
      ],
      { rejectHosted: true },
    );

    const res = await refreshPersonalAddresses({
      control,
      platform,
      endpoint: { peerId: SHED, label: 'Phone', platform: 'android' },
      registry,
      targetDevice: HOME,
    });

    expect(askedRps).toEqual([HOSTED_APP_RP_ID, PERSONAL_PASSKEY_RP_ID]);
    expect(res).toEqual({ updated: true, address: 'https://new-name.whombat.app/' });
    expect(registry.get(HOME)?.ownAddress).toBe('https://new-name.whombat.app/');
    // Unenrolled Whombats in the signed list are never marked enrolled by an address refresh.
    expect(registry.get(CABIN)).toBeUndefined();
  });

  it('reports unchanged when control returns the same host', async () => {
    const registry = createRegistry('community', memoryStorage());
    registry.put(signedInRecord(open(HOME, 'home.whombat.app') as never, undefined));
    const { control, platform } = fakeControlAndPlatform(
      [HOME],
      [{ appliance: HOME, host: 'home.whombat.app' }],
    );

    const res = await refreshPersonalAddresses({
      control,
      platform,
      endpoint: { peerId: SHED, label: 'Phone', platform: 'ios' },
      registry,
      targetDevice: HOME,
    });

    expect(res).toEqual({ updated: false, address: 'https://home.whombat.app/' });
  });
});
