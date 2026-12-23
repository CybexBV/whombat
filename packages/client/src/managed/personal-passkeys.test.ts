/** Your passkey (one-passkey.md): made, linked on several Whombats with one touch, and signing in on a page and a phone. */
import { KIT_PRF_SALT_V2_B64, kitKeyFromPrf, sealKitWithKey, toBase64url } from '@whombat/core/backup';
import { homePasskeyEndpointMessage } from '@whombat/home-api/v2';
import { CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { base64urlDecode, base64urlEncode } from '@whombat/protocol';
import {
  newPasskeyOwner,
  type OwnerPasskeyRecord,
  openPasskeyOwner,
  PERSONAL_PASSKEY_RP_ID,
  passkeyEnrollChallengeBase64url,
  personalPasskeyLinkChallengeBase64url,
  personalPasskeyRegisterChallengeBase64url,
  sealPasskeyOwner,
  signOwnerPasskey,
  verifyOwnerPasskey,
} from '@whombat/protocol/session';
import { generateIdentity } from '@whombat/secure-channel';
import { describe, expect, it, vi } from 'vitest';
import type { HomeAppSession } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { fakePeerId } from '../session/fake';
import { OperationError } from '../session/managed-ops';
import { type ApplianceSession, NotDeliveredError } from '../session/types';
import { ControlError } from './control';
import { bindYourKey } from './passkey-migration';
import { passkeySetupView } from './passkey-setup';
import { operationReason, PasskeyCancelled, PasskeyError, type PasskeyPlatform } from './passkeys';
import {
  createPersonalPasskeyListStore,
  enrollPersonalPasskeyList,
  joinWithPersonalPasskey,
  linkPersonalPasskey,
  makePersonalPasskey,
  makePersonalPasskeyOnHome,
  missingPersonalPasskey,
  type PersonalHomeSignIn,
  PersonalPasskeyListMissing,
  personalPasskeyCreationOptions,
  personalPasskeyNoneHere,
  personalPasskeyOutcomeWords,
  personalPasskeyProblem,
  personalPasskeyWords,
  personalSetupAfter,
  preparePersonalSignIn,
  setUpPersonalPasskeyHere,
  signInWithPersonalPasskey,
} from './personal-passkeys';
import { coseKeyOfAuthenticatorData, credentialPublicKeyOf } from './webauthn-cose';

const HOME = fakePeerId('home');
const CABIN = fakePeerId('cabin');
const SHED = fakePeerId('shed');
const ME = fakePeerId('this-browser');
const CRED = 'Y3JlZGVudGlhbC1wZXJzb25hbA';
const PRF = new Uint8Array(32).fill(7);
const nonce = (c: string) => c.repeat(64);

/* WebAuthn bytes ------------------------------------------------------------------------------------------------ */

/** A CBOR byte string's head and bytes. */
function cborBytes(bytes: Uint8Array): Uint8Array {
  const head =
    bytes.length < 24
      ? [0x40 | bytes.length]
      : bytes.length < 256
        ? [0x58, bytes.length]
        : [0x59, bytes.length >> 8, bytes.length & 0xff];
  return new Uint8Array([...head, ...bytes]);
}
const text = (s: string) => {
  const b = new TextEncoder().encode(s);
  return new Uint8Array([0x60 | b.length, ...b]);
};
/** An EC2 P-256 COSE key: {1: 2, 3: -7, -1: 1, -2: x, -3: y}. */
const COSE = new Uint8Array([
  0xa5,
  0x01,
  0x02,
  0x03,
  0x26,
  0x20,
  0x01,
  0x21,
  ...cborBytes(new Uint8Array(32).fill(1)),
  0x22,
  ...cborBytes(new Uint8Array(32).fill(2)),
]);
/** Authenticator data with attested credential data (and extensions, when `ed`). */
function authData(ed = false): Uint8Array {
  const id = new TextEncoder().encode('credential-personal');
  const ext = ed ? [0xa1, ...text('credProtect'), 0x02] : [];
  return new Uint8Array([
    ...new Uint8Array(32),
    0x45 | (ed ? 0x80 : 0),
    0,
    0,
    0,
    0,
    ...new Uint8Array(16),
    id.length >> 8,
    id.length & 0xff,
    ...id,
    ...COSE,
    ...ext,
  ]);
}
function attestationObject(data: Uint8Array): string {
  return base64urlEncode(
    new Uint8Array([
      0xa3,
      ...text('fmt'),
      ...text('none'),
      ...text('attStmt'),
      0xa0,
      ...text('authData'),
      ...cborBytes(data),
    ]),
  );
}

describe('a new passkey’s public key', () => {
  it('is the COSE key in its authenticator data, with or without extensions after it', () => {
    expect(coseKeyOfAuthenticatorData(authData())).toBe(base64urlEncode(COSE));
    expect(coseKeyOfAuthenticatorData(authData(true))).toBe(base64urlEncode(COSE));
  });

  it('comes from the attestation object when the browser gave no authenticator data', () => {
    expect(
      credentialPublicKeyOf({ response: { attestationObject: attestationObject(authData(true)) } }),
    ).toBe(base64urlEncode(COSE));
    expect(credentialPublicKeyOf({ response: { attestationObject: 'o2NmbXRkbm9uZQ' } })).toBeNull();
  });
});

/* A fake Whombat ------------------------------------------------------------------------------------------------- */

type Answer = (
  input: never,
) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>;
const ok = (body: unknown) => ({ status: 200, body });
const summary = (id = CRED) => ({
  id,
  name: 'Chrome',
  accountId: 'acc_mara',
  personName: 'Mara',
  createdAt: '2026-11-30T10:00:00Z',
  lastUsedAt: null,
  synced: true,
  current: false,
  rpId: PERSONAL_PASSKEY_RP_ID,
});

function whombat(peer: string, host: string, answers: Record<string, Answer> = {}) {
  const calls: { op: string; input: Record<string, unknown> }[] = [];
  const all: Record<string, Answer> = {
    'personalPasskey.begin': () =>
      ok({
        nonce: nonce(peer === HOME ? 'a' : peer === CABIN ? 'b' : 'c'),
        rpId: PERSONAL_PASSKEY_RP_ID,
        appliance: peer,
        host,
        user: { name: 'mara@example.com' },
        excludeCredentialIds: ['b2xk'],
        timeoutMs: 120_000,
      }),
    'personalPasskey.register': () => ok(summary()),
    'personalPasskey.link': () => ok(summary()),
    'personalPasskey.record': () => ok({ record: null, places: [] }),
    'backup.passkeyKey.set': () =>
      ok({
        bringBack: {
          state: 'ready',
          setup: 'saving',
          passkeys: 1,
          lockedAt: null,
          nasCopyAt: null,
          paperAt: null,
        },
      }),
    ...answers,
  };
  const session = {
    state: () => ({ status: 'open', info: { appliance: { id: peer } } }),
    invoke: async (op: string, input: unknown) => {
      calls.push({ op, input: input as Record<string, unknown> });
      const a = all[op];
      return a ? a(input as never) : { status: 404, body: { error: { code: 'unknown_op' } } };
    },
    close: () => {},
  } as unknown as ApplianceSession;
  const of = (op: string) => calls.filter((c) => c.op === op).map((c) => c.input);
  return { session, calls, of };
}

/** An authenticator holding your passkey (its owner handle), PRF given at creation or on use as told. */
function authenticator(
  options: {
    prfAtCreate?: boolean;
    prfOnGet?: boolean;
    handle?: string;
    cancelGet?: number;
    refused?: boolean;
    prfCancel?: boolean;
  } = {},
) {
  const seen = {
    create: [] as Record<string, unknown>[],
    get: [] as Record<string, unknown>[],
    prf: [] as { rpId?: string }[],
    forgot: [] as { id: string; rpId?: string }[],
  };
  let cancels = options.cancelGet ?? 0;
  const platform: PasskeyPlatform = {
    isAvailable: async () => true,
    supportsConditional: async () => false,
    async create(o) {
      seen.create.push(o as unknown as Record<string, unknown>);
      return {
        id: CRED,
        rawId: CRED,
        type: 'public-key',
        response: { clientDataJSON: 'e30', attestationObject: attestationObject(authData()) },
        clientExtensionResults: options.refused
          ? { prf: { enabled: false } }
          : options.prfAtCreate
            ? { prf: { enabled: true, results: { first: toBase64url(PRF) } } }
            : { prf: { enabled: true } },
      };
    },
    async get(o) {
      seen.get.push(o as unknown as Record<string, unknown>);
      if (cancels > 0) {
        cancels--;
        throw new PasskeyCancelled();
      }
      return {
        id: CRED,
        rawId: CRED,
        type: 'public-key',
        response: {
          clientDataJSON: 'e30',
          authenticatorData: 'AAAA',
          signature: 'AAAA',
          ...(options.handle && { userHandle: options.handle }),
        },
        clientExtensionResults:
          options.prfOnGet === false ? {} : { prf: { results: { first: toBase64url(PRF) } } },
      };
    },
    async prf(input) {
      seen.prf.push({ ...(input.rpId && { rpId: input.rpId }) });
      if (options.prfCancel) throw new PasskeyCancelled();
      return {
        credentialId: input.credentialIds[0] as string,
        output: new Uint8Array(PRF),
        ...(options.handle && { userHandle: options.handle }),
      };
    },
    async forget(id, rpId) {
      seen.forgot.push({ id, ...(rpId && { rpId }) });
    },
  };
  return { platform, seen };
}

/** Your passkey's list as a device made it: naming `appliances`, sealed with `PRF`. */
function listOf(appliances: string[], revision = 1) {
  const owner = newPasskeyOwner();
  const record = signOwnerPasskey(
    {
      kind: 'whombat.owner-passkey/1',
      credentialId: CRED,
      userHandle: owner.userHandle,
      publicKey: base64urlEncode(COSE),
      revision,
      appliances,
      sealedSeed: sealPasskeyOwner(owner.seed, PRF, CRED),
    },
    owner.seed,
  );
  return { owner, record };
}

/* Making it ----------------------------------------------------------------------------------------------------- */

describe('making your passkey', () => {
  const begin = {
    nonce: nonce('a'),
    rpId: PERSONAL_PASSKEY_RP_ID,
    appliance: HOME,
    host: 'home.whombat.app',
    user: { name: 'mara@example.com' },
    excludeCredentialIds: ['b2xk'],
    timeoutMs: 120_000,
  };

  it('asks under whombat.app with the owner handle, the box’s challenge and the PRF', () => {
    const o = personalPasskeyCreationOptions(begin, {
      appliance: HOME,
      endpoint: ME,
      userHandle: 'h'.repeat(63),
    });
    expect(o.rp.id).toBe('whombat.app');
    expect(o.user).toEqual({ id: 'h'.repeat(63), name: 'mara@example.com', displayName: 'Your Whombats' });
    expect(o.challenge).toBe(
      personalPasskeyRegisterChallengeBase64url({ nonce: begin.nonce, appliance: HOME, endpoint: ME }),
    );
    expect(o.excludeCredentials).toEqual([{ id: 'b2xk', type: 'public-key' }]);
    expect(o.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' });
    expect(o.extensions).toHaveProperty('prf.eval.first');
  });

  it('refuses a begin for another Whombat or another RP ID, before anything is made', () => {
    expect(() =>
      personalPasskeyCreationOptions(begin, { appliance: CABIN, endpoint: ME, userHandle: 'h'.repeat(63) }),
    ).toThrow(PasskeyError);
    expect(() =>
      personalPasskeyCreationOptions(
        { ...begin, rpId: 'home.whombat.app' },
        { appliance: HOME, endpoint: ME, userHandle: 'h'.repeat(63) },
      ),
    ).toThrow(PasskeyError);
  });

  it('signs a list naming this Whombat and its key, seals the owner key, and arms the backups in one touch', async () => {
    const box = whombat(HOME, 'home.whombat.app');
    const { platform, seen } = authenticator({ prfAtCreate: true });
    const made = await makePersonalPasskey({
      session: box.session,
      platform,
      appliance: HOME,
      endpoint: ME,
      name: 'Chrome on Linux',
      armBackups: true,
    });
    expect(seen.create).toHaveLength(1);
    expect(seen.prf).toHaveLength(0);
    const sent = box.of('personalPasskey.register')[0] as { record: OwnerPasskeyRecord; places: unknown };
    const record = verifyOwnerPasskey(sent.record, sent.record.userHandle);
    expect(record).toMatchObject({
      credentialId: CRED,
      revision: 1,
      appliances: [HOME],
      publicKey: base64urlEncode(COSE),
    });
    expect(openPasskeyOwner(sent.record, PRF)).not.toBeNull();
    expect(sent.places).toEqual([{ appliance: HOME, host: 'home.whombat.app' }]);
    expect(made.list.record).toEqual(sent.record);
    // The Whombat's own backup key, bound to it: never the PRF output itself.
    const key = box.of('backup.passkeyKey.set')[0] as { key: string };
    expect(key.key).toBe(toBase64url(kitKeyFromPrf(new Uint8Array(PRF), HOME)));
    expect(made.backups).toBe('armed');
  });

  const BRING_BACK = {
    state: 'ready',
    passkeys: 1,
    lockedAt: null,
    nasCopyAt: null,
    paperAt: null,
  };
  it('checks the backup the Whombat saved with the same touch, so it counts as checked', async () => {
    const key = kitKeyFromPrf(new Uint8Array(PRF), HOME);
    const material = JSON.stringify({
      kind: 'whombat.backup-recovery-material/1',
      applianceId: 'wb-home',
      generation: 3,
      createdAt: '2026-11-04T10:00:00Z',
      repository: 'rest:http://192.0.2.40:8747/home/',
      restUser: 'home',
      restPassword: 'rest-secret',
      repositoryPassword: 'repo-secret',
      repositoryId: 'repo-1',
      manifestKey: 'ed25519:AAAA',
    });
    const proof = 'p'.repeat(43);
    const box = whombat(HOME, 'home.whombat.app', {
      'backup.passkeyKey.set': () => ok({ bringBack: { ...BRING_BACK, setup: 'verify' } }),
      'backup.passkeyKey.verifyBegin': () =>
        ok({
          salt: KIT_PRF_SALT_V2_B64,
          envelope: sealKitWithKey(material, key, HOME),
          challenge: sealKitWithKey(proof, key, `verification:${HOME}`),
        }),
      'backup.passkeyKey.verifyConfirm': () => ok({ bringBack: { ...BRING_BACK, setup: 'verified' } }),
    });
    const { platform, seen } = authenticator({ prfAtCreate: true });
    const made = await makePersonalPasskey({
      session: box.session,
      platform,
      appliance: HOME,
      endpoint: ME,
      name: 'Chrome on Linux',
      armBackups: true,
    });
    expect(made.backups).toBe('armed');
    expect(box.of('backup.passkeyKey.verifyConfirm')).toEqual([{ proof }]);
    expect(seen.prf).toHaveLength(0);
  });

  it('asks once more under whombat.app where the platform gives the PRF only on use; a member’s arms nothing', async () => {
    const box = whombat(HOME, 'home.whombat.app');
    const { platform, seen } = authenticator({ prfAtCreate: false });
    const made = await makePersonalPasskey({
      session: box.session,
      platform,
      appliance: HOME,
      endpoint: ME,
      name: 'x',
    });
    expect(seen.prf).toEqual([{ rpId: 'whombat.app' }]);
    expect(box.of('backup.passkeyKey.set')).toHaveLength(0);
    expect(made.backups).toBe('skipped');
  });

  it('keeps nothing when the passkey can’t give the PRF, and the device forgets the one it saved', async () => {
    const box = whombat(HOME, 'home.whombat.app');
    const { platform, seen } = authenticator({ refused: true });
    await expect(
      makePersonalPasskey({ session: box.session, platform, appliance: HOME, endpoint: ME, name: 'x' }),
    ).rejects.toMatchObject({ code: 'unsupported' });
    expect(box.of('personalPasskey.register')).toHaveLength(0);
    expect(seen.forgot).toEqual([{ id: CRED, rpId: 'whombat.app' }]);
  });

  it('forgets a new passkey when the second touch is dismissed or the box refuses it', async () => {
    const dismissed = authenticator({ prfAtCreate: false, prfCancel: true });
    await expect(
      makePersonalPasskey({
        session: whombat(HOME, 'home.whombat.app').session,
        platform: dismissed.platform,
        appliance: HOME,
        endpoint: ME,
        name: 'x',
      }),
    ).rejects.toBeInstanceOf(PasskeyCancelled);
    expect(dismissed.seen.forgot).toEqual([{ id: CRED, rpId: 'whombat.app' }]);

    // The last two: another device added or removed one meanwhile (PK-15).
    for (const code of ['passkey_invalid', 'passkey_limit', 'passkey_required', 'passkey_wait']) {
      const refusing = whombat(HOME, 'home.whombat.app', {
        'personalPasskey.register': () => ({
          status: 403,
          body: { error: { code: 'forbidden', message: 'no', details: { code } } },
        }),
      });
      const refused = authenticator({ prfAtCreate: true });
      await expect(
        makePersonalPasskey({
          session: refusing.session,
          platform: refused.platform,
          appliance: HOME,
          endpoint: ME,
          name: 'x',
        }),
      ).rejects.toBeInstanceOf(OperationError);
      expect(refused.seen.forgot, code).toEqual([{ id: CRED, rpId: 'whombat.app' }]);
    }
  });

  it('keeps a new passkey when the box’s answer was lost: the box may have kept it', async () => {
    const lost = whombat(HOME, 'home.whombat.app', {
      'personalPasskey.register': () => {
        throw new NotDeliveredError('personalPasskey.register', 'r');
      },
    });
    const { platform, seen } = authenticator({ prfAtCreate: true });
    await expect(
      makePersonalPasskey({ session: lost.session, platform, appliance: HOME, endpoint: ME, name: 'x' }),
    ).rejects.toBeInstanceOf(NotDeliveredError);
    expect(seen.forgot).toEqual([]);
  });
});

/* Linking it ------------------------------------------------------------------------------------------------------ */

describe('linking your passkey', () => {
  it('links every Whombat that answers with one touch, and says which one didn’t', async () => {
    const { owner, record } = listOf([HOME]);
    const home = whombat(HOME, 'home.whombat.app', {
      'personalPasskey.record': () => ok({ record, places: [{ appliance: HOME, host: 'home.whombat.app' }] }),
    });
    const cabin = whombat(CABIN, 'cabin.whombat.app');
    const shed = whombat(SHED, 'shed.whombat.app', {
      'personalPasskey.begin': () => {
        throw new NotDeliveredError('personalPasskey.begin', 'r');
      },
    });
    const { platform, seen } = authenticator({ handle: owner.userHandle });
    const done = await linkPersonalPasskey({
      targets: [
        { appliance: HOME, session: home.session, armBackups: true },
        { appliance: CABIN, session: cabin.session, name: 'Cabin' },
        { appliance: SHED, session: shed.session, name: 'Shed' },
      ],
      platform,
      endpoint: ME,
      name: 'Chrome',
    });
    // One touch, over both Whombats that answered, the person picking theirs.
    expect(seen.get).toHaveLength(1);
    expect(seen.prf).toHaveLength(0);
    const items = [
      { appliance: HOME, nonce: nonce('a') },
      { appliance: CABIN, nonce: nonce('b') },
    ];
    expect(seen.get[0]).toMatchObject({
      rpId: 'whombat.app',
      challenge: personalPasskeyLinkChallengeBase64url({ items, endpoint: ME }),
      userVerification: 'required',
    });
    expect(seen.get[0]).not.toHaveProperty('allowCredentials');
    // A new revision adds the cabin; both get the same list.
    const linked = cabin.of('personalPasskey.link')[0] as { record: OwnerPasskeyRecord; places: unknown[] };
    expect(verifyOwnerPasskey(linked.record, owner.userHandle)).toMatchObject({
      revision: 2,
      appliances: [HOME, CABIN],
    });
    expect((home.of('personalPasskey.link')[0] as { record: unknown }).record).toEqual(linked.record);
    expect(linked.places).toEqual([
      { appliance: HOME, host: 'home.whombat.app' },
      { appliance: CABIN, host: 'cabin.whombat.app' },
    ]);
    expect(done.outcomes.map((o) => o.kind)).toEqual(['linked', 'linked', 'offline']);
    // Only the person's own Whombat gets its backup key.
    expect(home.of('backup.passkeyKey.set')).toHaveLength(1);
    expect(cabin.of('backup.passkeyKey.set')).toHaveLength(0);
    expect(done.list.record.revision).toBe(2);
    expect(personalPasskeyOutcomeWords(done.outcomes)).toContain('Shed');
  });

  it('uses this device’s list, taking control’s Whombats too when it knows a newer one', async () => {
    const { owner, record: mine } = listOf([HOME]);
    const { signature: _, ...doc } = mine;
    const newer = signOwnerPasskey({ ...doc, revision: 3, appliances: [HOME, SHED] }, owner.seed);
    const cabin = whombat(CABIN, 'cabin.whombat.app', {
      'personalPasskey.record': () => ok({ record: newer, places: [] }),
    });
    const { platform, seen } = authenticator({ handle: owner.userHandle });
    const done = await linkPersonalPasskey({
      targets: [{ appliance: CABIN, session: cabin.session }],
      platform,
      endpoint: ME,
      name: 'Chrome',
      list: { record: mine, places: [] },
    });
    // The person picks the passkey: the one this device kept never hides a newer one.
    expect(seen.get[0]).not.toHaveProperty('allowCredentials');
    expect(done.list.record).toMatchObject({ revision: 4, appliances: [HOME, SHED, CABIN] });
  });

  it('asks the next Whombat for control’s list when one can’t, though this device keeps one', async () => {
    const { owner, record: mine } = listOf([HOME]);
    const { signature: _, ...doc } = mine;
    const newer = signOwnerPasskey({ ...doc, revision: 3, appliances: [HOME, SHED] }, owner.seed);
    const unavailable = () => ({
      status: 503,
      body: { error: { code: 'unavailable', message: 'No Link', details: { code: 'unavailable' } } },
    });
    const cabin = whombat(CABIN, 'cabin.whombat.app', { 'personalPasskey.record': unavailable });
    const shed = whombat(SHED, 'shed.whombat.app', {
      'personalPasskey.record': () => ok({ record: newer, places: [] }),
    });
    const { platform } = authenticator({ handle: owner.userHandle });
    const done = await linkPersonalPasskey({
      targets: [
        { appliance: CABIN, session: cabin.session },
        { appliance: SHED, session: shed.session },
      ],
      platform,
      endpoint: ME,
      name: 'Chrome',
      list: { record: mine, places: [] },
    });
    expect(shed.of('personalPasskey.record')).toHaveLength(1);
    expect(done.list.record).toMatchObject({ revision: 4, appliances: [HOME, SHED, CABIN] });
  });

  it('asks the next Whombat when control’s answer through one is empty, three at most', async () => {
    const { owner, record } = listOf([HOME]);
    const cabin = whombat(CABIN, 'cabin.whombat.app');
    const shed = whombat(SHED, 'shed.whombat.app', {
      'personalPasskey.record': () => ok({ record, places: [] }),
    });
    const { platform } = authenticator({ handle: owner.userHandle });
    const done = await linkPersonalPasskey({
      targets: [
        { appliance: CABIN, session: cabin.session },
        { appliance: SHED, session: shed.session },
      ],
      platform,
      endpoint: ME,
      name: 'Chrome',
    });
    expect(done.list.record).toMatchObject({ revision: 2, appliances: [HOME, CABIN, SHED] });

    const empty = ['one', 'two', 'three', 'four'].map((n) => ({
      appliance: fakePeerId(n),
      ...whombat(fakePeerId(n), `${n}.whombat.app`),
    }));
    const missing = linkPersonalPasskey({
      targets: empty.map(({ appliance, session }) => ({ appliance, session })),
      platform: authenticator({ handle: owner.userHandle }).platform,
      endpoint: ME,
      name: 'Chrome',
    });
    await expect(missing).rejects.toBeInstanceOf(PersonalPasskeyListMissing);
    expect(empty.map((w) => w.of('personalPasskey.record').length)).toEqual([1, 1, 1, 0]);
  });

  it('links at most 32 Whombats with one touch and leaves the others for the next', async () => {
    const { owner, record } = listOf([HOME]);
    const peers = Array.from({ length: 33 }, (_, i) => fakePeerId(`box-${i}`));
    const boxes = peers.map((peer, i) =>
      whombat(peer, `box-${i}.whombat.app`, { 'personalPasskey.record': () => ok({ record, places: [] }) }),
    );
    const { platform, seen } = authenticator({ handle: owner.userHandle });
    const done = await linkPersonalPasskey({
      targets: peers.map((appliance, i) => ({
        appliance,
        session: (boxes[i] as (typeof boxes)[number]).session,
      })),
      platform,
      endpoint: ME,
      name: 'Chrome',
    });
    expect(seen.get).toHaveLength(1);
    expect(done.outcomes.filter((o) => o.kind === 'linked')).toHaveLength(32);
    expect(done.outcomes[32]).toMatchObject({ kind: 'failed' });
    expect(boxes[32]?.of('personalPasskey.link')).toHaveLength(0);
  });

  it('says a Whombat without its own address as that, not as “not reached”', async () => {
    const cabin = whombat(CABIN, 'cabin.whombat.app', {
      'personalPasskey.begin': () => ({
        status: 409,
        body: {
          error: { code: 'conflict', message: 'No address', details: { code: 'own_address_unavailable' } },
        },
      }),
    });
    const { platform } = authenticator({ handle: newPasskeyOwner().userHandle });
    const error = await linkPersonalPasskey({
      targets: [{ appliance: CABIN, session: cabin.session }],
      platform,
      endpoint: ME,
      name: 'Chrome',
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OperationError);
    expect(operationReason(error as OperationError)).toBe('own_address_unavailable');
  });

  it('can’t add a Whombat without a list, and says so', async () => {
    const { owner } = listOf([HOME]);
    const cabin = whombat(CABIN, 'cabin.whombat.app');
    const { platform } = authenticator({ handle: owner.userHandle });
    const failed = linkPersonalPasskey({
      targets: [{ appliance: CABIN, session: cabin.session }],
      platform,
      endpoint: ME,
      name: 'Chrome',
    });
    await expect(failed).rejects.toBeInstanceOf(PersonalPasskeyListMissing);
    await failed.catch((e) => expect(personalPasskeyProblem(e)).toBe(personalPasskeyWords().errors.noList));
    expect(cabin.of('personalPasskey.link')).toHaveLength(0);
  });

  it('offers to make one here when the passkey picked opens no Whombat, or none was picked', () => {
    const problemOf = (e: unknown) => personalPasskeyProblem(e);
    expect(personalSetupAfter(new PersonalPasskeyListMissing(), 'link', problemOf)).toEqual({
      way: 'make',
      problem: personalPasskeyWords().errors.noListHere,
    });
    expect(personalSetupAfter(new PasskeyCancelled(), 'link', problemOf)).toEqual({
      way: 'make',
      problem: null,
    });
    expect(personalSetupAfter(new PasskeyError('unsupported'), 'link', problemOf)).toEqual({
      way: 'link',
      problem: personalPasskeyWords().errors.unsupported,
    });
    // Making one already: a dismissed prompt stays there and says nothing.
    expect(personalSetupAfter(new PasskeyCancelled(), 'make', problemOf)).toEqual({
      way: 'make',
      problem: null,
    });
  });

  it('links nothing when the prompt was dismissed; setup then offers to make one', async () => {
    const home = whombat(HOME, 'home.whombat.app');
    const { platform } = authenticator({ cancelGet: 1 });
    await expect(
      setUpPersonalPasskeyHere({
        session: home.session,
        platform,
        appliance: HOME,
        endpoint: ME,
        name: 'Chrome',
        way: 'link',
      }),
    ).rejects.toBeInstanceOf(PasskeyCancelled);
    expect(home.of('personalPasskey.link')).toHaveLength(0);
    const made = await setUpPersonalPasskeyHere({
      session: home.session,
      platform: authenticator({ prfAtCreate: true }).platform,
      appliance: HOME,
      endpoint: ME,
      name: 'Chrome',
      way: 'make',
    });
    expect(made.way).toBe('made');
  });

  it('asks one more touch for the PRF only when a Whombat has to be added', async () => {
    const { owner, record } = listOf([HOME]);
    const home = whombat(HOME, 'home.whombat.app');
    const { platform, seen } = authenticator({ handle: owner.userHandle, prfOnGet: false });
    const done = await linkPersonalPasskey({
      targets: [{ appliance: HOME, session: home.session }],
      platform,
      endpoint: ME,
      name: 'Chrome',
      list: { record, places: [] },
    });
    // Already on the list: linked with it as it is, no second touch.
    expect(seen.prf).toHaveLength(0);
    expect(done.list.record).toEqual(record);
  });
});

/** What a Whombat answers when it let this device in. */
const enrolled = {
  accountId: 'acc_mara',
  name: 'Mara',
  principals: [],
  endpoint: {
    endpointId: 'end_1',
    peerId: ME,
    label: 'Chrome',
    platform: 'web',
    accountId: 'acc_mara',
    createdAt: '2026-11-30T10:00:00Z',
    lastSeenAt: '2026-11-30T10:00:00Z',
    current: true,
    revokedAt: null,
    revocation: 'none',
  },
  authzGeneration: 1,
};

/* Signing in on a page ---------------------------------------------------------------------------------------- */

describe('signing in on a Whombat’s page', () => {
  const page = (personal: boolean) =>
    whombat(HOME, 'home.whombat.app', {
      'boxPasskey.enroll.begin': () =>
        ok({
          nonce: nonce('d'),
          rpId: 'home.whombat.app',
          timeoutMs: 120_000,
          ...(personal && { personalRpId: PERSONAL_PASSKEY_RP_ID }),
        }),
      'boxPasskey.enroll': () => ok(enrolled),
    });
  const input = (session: ApplianceSession, platform: PasskeyPlatform) => ({
    session,
    platform,
    endpointPeerId: ME,
    endpoint: { label: 'Chrome', platform: 'web' as const },
    appliance: HOME,
  });

  it('asks for your passkey first, bound to this browser’s key, and keeps the backup key for the app', async () => {
    const box = page(true);
    const { platform, seen } = authenticator({ handle: 'h' });
    const joined = await joinWithPersonalPasskey(input(box.session, platform));
    expect(seen.get[0]).toMatchObject({
      rpId: 'whombat.app',
      challenge: passkeyEnrollChallengeBase64url({ nonce: nonce('d'), endpoint: ME }),
      userVerification: 'required',
    });
    expect(seen.get[0]).not.toHaveProperty('allowCredentials');
    expect(joined.via).toBe('personal');
    expect(joined.backupKey?.key).toBe(toBase64url(kitKeyFromPrf(new Uint8Array(PRF), HOME)));
    // The PRF's output never goes to the box.
    expect(JSON.stringify(box.of('boxPasskey.enroll'))).not.toContain(toBase64url(PRF));
  });

  it('falls back to the address’s own passkey when the person has none of theirs, unless told not to', async () => {
    const box = page(true);
    const { platform, seen } = authenticator({ cancelGet: 1 });
    const joined = await joinWithPersonalPasskey(input(box.session, platform));
    expect(seen.get.map((o) => o.rpId)).toEqual(['whombat.app', 'home.whombat.app']);
    expect(joined).toMatchObject({ via: 'box', backupKey: null });
    await expect(
      joinWithPersonalPasskey({
        ...input(page(true).session, authenticator({ cancelGet: 1 }).platform),
        fallback: false,
      }),
    ).rejects.toBeInstanceOf(PasskeyCancelled);
  });

  it('asks only for the address’s own passkey on a box that names no RP ID of yours', async () => {
    const { platform, seen } = authenticator();
    const joined = await joinWithPersonalPasskey(input(page(false).session, platform));
    expect(seen.get.map((o) => o.rpId)).toEqual(['home.whombat.app']);
    expect(joined.via).toBe('box');
  });
});

/* Signing in on a phone ----------------------------------------------------------------------------------------- */

describe('signing in on a phone through control', () => {
  const ENDPOINT = { peerId: ME, label: 'Pixel 9', platform: 'android' as const };
  const options = (
    n = nonce('e'),
    challenge = passkeyEnrollChallengeBase64url({ nonce: nonce('e'), endpoint: ME }),
  ) => ({
    challengeId: 'ch_1',
    nonce: n,
    options: { challenge, rpId: 'whombat.app', allowCredentials: [{ id: 'x', type: 'public-key' }] },
  });

  it('refuses control’s options unless they let in this device’s key and no other', async () => {
    await expect(
      preparePersonalSignIn({ personalPasskeyOptions: async () => options(nonce('e'), 'not-it') }, ME),
    ).rejects.toMatchObject({ code: 'challenge_mismatch' });
    const ready = await preparePersonalSignIn({ personalPasskeyOptions: async () => options() }, ME);
    expect(ready.options).not.toHaveProperty('allowCredentials');
    expect(ready.options).toMatchObject({ rpId: 'whombat.app', userVerification: 'required' });
  });

  it('pins each Whombat of the signed list, lets the touch in at each, and reports one that doesn’t answer', async () => {
    const { owner, record } = listOf([HOME, CABIN, SHED]);
    const home = whombat(HOME, 'home.whombat.app', { 'enroll.passkey': () => ok(enrolled) });
    const cabin = whombat(CABIN, 'cabin.whombat.app', {
      'enroll.passkey': () => ({
        status: 409,
        body: { error: { code: 'conflict', details: { code: 'endpoint_enrolled' } } },
      }),
    });
    const opened: { appliance: string; host: string | null }[] = [];
    const { platform } = authenticator({ handle: owner.userHandle });
    const done = await signInWithPersonalPasskey({
      control: {
        personalPasskeyOptions: async () => options(),
        personalPasskeyVerify: async () => ({
          list: {
            record,
            places: [
              { appliance: HOME, host: 'home.whombat.app' },
              { appliance: fakePeerId('not-on-the-list'), host: 'other.whombat.app' },
            ],
          },
        }),
      },
      platform,
      endpoint: ENDPOINT,
      openEnroll: async (target) => {
        opened.push(target);
        if (target.appliance === SHED) throw new Error('offline');
        return target.appliance === HOME ? home.session : cabin.session;
      },
    });
    expect(opened.map((o) => o.appliance).sort()).toEqual([HOME, CABIN, SHED].sort());
    expect(opened.find((o) => o.appliance === HOME)?.host).toBe('home.whombat.app');
    expect(done.outcomes.map((o) => o.kind)).toEqual(['open', 'open', 'offline']);
    expect(home.of('enroll.passkey')[0]).toMatchObject({
      nonce: nonce('e'),
      endpoint: { label: 'Pixel 9', platform: 'android' },
    });
    // A place for a Whombat the list doesn't name is dropped.
    expect(done.list.places).toEqual([{ appliance: HOME, host: 'home.whombat.app' }]);
    const first = done.outcomes[0];
    expect(first?.kind === 'open' && first.backupKey?.key).toBe(
      toBase64url(kitKeyFromPrf(new Uint8Array(PRF), HOME)),
    );
  });

  it('trusts no list control sends unless the touch’s own user handle signed it', async () => {
    const { record } = listOf([HOME]);
    const { platform } = authenticator({ handle: listOf([HOME]).owner.userHandle });
    await expect(
      signInWithPersonalPasskey({
        control: {
          personalPasskeyOptions: async () => options(),
          personalPasskeyVerify: async () => ({ list: { record, places: [] } }),
        },
        platform,
        endpoint: ENDPOINT,
        openEnroll: async () => null,
      }),
    ).rejects.toMatchObject({ code: 'options_mismatch' });
  });

  it('hands over to the account’s older passkey when yours can’t sign in here yet', async () => {
    const { record, owner } = listOf([HOME]);
    const { platform } = authenticator({ handle: owner.userHandle });
    const failing: PasskeyPlatform = {
      ...platform,
      get: async () => Promise.reject(new PasskeyError('failed')),
    };
    const attempt = (control: Parameters<typeof signInWithPersonalPasskey>[0]['control'], p = platform) =>
      signInWithPersonalPasskey({
        control,
        platform: p,
        endpoint: ENDPOINT,
        openEnroll: async () => null,
      }).then(
        () => null,
        (error: unknown) => error,
      );
    const verify = async () => ({ list: { record, places: [] } });
    // An older control, a platform that can't ask under whombat.app, a passkey control keeps no list of.
    const older = async () => Promise.reject(new ControlError('not_found', 'no'));
    expect(
      personalPasskeyNoneHere(
        await attempt({ personalPasskeyOptions: older, personalPasskeyVerify: verify }),
      ),
    ).toBe(true);
    expect(
      personalPasskeyNoneHere(
        await attempt(
          { personalPasskeyOptions: async () => options(), personalPasskeyVerify: verify },
          failing,
        ),
      ),
    ).toBe(true);
    const unknown = async () =>
      Promise.reject(new ControlError('passkey_invalid', 'no', {}, 'passkey_unknown'));
    expect(
      personalPasskeyNoneHere(
        await attempt({ personalPasskeyOptions: async () => options(), personalPasskeyVerify: unknown }),
      ),
    ).toBe(true);
    // A touch control refused is said, not handed over.
    const refused = async () => Promise.reject(new ControlError('passkey_invalid', 'no'));
    expect(
      personalPasskeyNoneHere(
        await attempt({ personalPasskeyOptions: async () => options(), personalPasskeyVerify: refused }),
      ),
    ).toBe(false);
  });
});

/* The list on this device and the status ---------------------------------------------------------------------- */

describe('the list this device keeps', () => {
  it('keeps the newest revision of a credential and drops one that isn’t signed', () => {
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    };
    const store = createPersonalPasskeyListStore(storage);
    const { owner, record } = listOf([HOME], 2);
    store.put({ record, places: [] });
    const { signature: _, ...doc } = record;
    store.put({ record: signOwnerPasskey({ ...doc, revision: 1 }, owner.seed), places: [] });
    expect(store.get()?.record.revision).toBe(2);
    data.set(
      'whombat:personal-passkey-list',
      JSON.stringify({ record: { ...record, revision: 9 }, places: [] }),
    );
    expect(store.get()).toBeNull();
  });

  it('keeps a Whombat whose link didn’t go through to be linked again, until it takes it', () => {
    const data = new Map<string, string>();
    const store = createPersonalPasskeyListStore({
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    });
    const { owner, record } = listOf([HOME, CABIN], 2);
    store.put({ record, places: [] }, [
      { appliance: HOME, kind: 'linked' },
      { appliance: CABIN, kind: 'offline' },
    ]);
    expect(store.unlinked()).toEqual([CABIN]);
    // Signing in with it at HOME says nothing about CABIN.
    store.put({ record, places: [] });
    expect(store.unlinked()).toEqual([CABIN]);
    const { signature: _, ...doc } = record;
    store.put({ record: signOwnerPasskey({ ...doc, revision: 3 }, owner.seed), places: [] }, [
      { appliance: CABIN, kind: 'linked' },
    ]);
    expect(store.unlinked()).toEqual([]);
    store.put({ record: signOwnerPasskey({ ...doc, revision: 4 }, owner.seed), places: [] }, [
      { appliance: CABIN, kind: 'failed' },
    ]);
    expect(store.unlinked()).toEqual([CABIN]);
    store.clear();
    expect(store.unlinked()).toEqual([]);
  });
});

describe('the one setup status', () => {
  it('counts your passkey linked here as set up, whatever older passkeys there are', () => {
    const base = { hasPasskey: true, linked: true, allLinked: true, bringBack: null };
    expect(
      passkeySetupView({ ...base, hasPasskey: false, linked: false, allLinked: false, personal: 'linked' })
        .phase,
    ).toBe('ready');
    expect(passkeySetupView(base).phase).toBe('ready');
  });

  it('finds enrolled Whombats missing from the signed list or marked unlinked', () => {
    const { record } = listOf([HOME, CABIN], 2);
    const known = [
      { device: 'd-home', peerId: HOME, enrolled: true },
      { device: 'd-cabin', peerId: CABIN, enrolled: true },
      { device: 'd-shed', peerId: SHED, enrolled: true },
      { device: 'd-off', peerId: fakePeerId('off'), enrolled: false },
    ];
    expect(missingPersonalPasskey(known, { record, places: [] }, HOME, [CABIN]).map((k) => k.peerId)).toEqual(
      [CABIN, SHED],
    );
    expect(missingPersonalPasskey(known, null, HOME, [])).toEqual([]);
  });

  it('marks older boxes (< minor 89) as needsBoxTouch on web personal enrollment', async () => {
    const { owner, record } = listOf([HOME, CABIN], 1);
    const fakeOldSession = {
      state: () => ({ status: 'open', info: { protocol: { major: 5, minor: 88 } } }),
      close: vi.fn(),
    } as unknown as ApplianceSession;
    const result = await enrollPersonalPasskeyList({
      nonce: nonce('a'),
      response: {
        id: record.credentialId,
        rawId: record.credentialId,
        type: 'public-key',
        response: {
          clientDataJSON: 'e30',
          authenticatorData: 'AA',
          signature: 'AA',
          userHandle: owner.userHandle,
        },
        clientExtensionResults: {},
      },
      prf: null,
      list: { record, places: [{ appliance: HOME, host: 'home.whombat.app' }] },
      endpoint: { label: 'Browser', platform: 'web' },
      openEnroll: async ({ host }) => (host ? fakeOldSession : Promise.reject(new Error('no host'))),
    });
    expect(result.outcomes[0]).toMatchObject({
      appliance: HOME,
      kind: 'refused',
      needsBoxTouch: true,
    });
    expect(result.outcomes[1]).toMatchObject({
      appliance: CABIN,
      kind: 'offline',
      noHost: true,
    });
  });
});

/* Home boxes (Whombat home.md, your passkey on a Home box) ---------------------------------------------------- */

const LINDEN = fakePeerId('linden');
const ORCHARD = fakePeerId('orchard');
/** The app's own Home key, which a Home box knows this device by. */
const HOME_KEY = fakePeerId('this-browser-home');
const HOME_WAY = CALL_EXAMPLES['personalPasskey.link'].output.way;

/** A Home box answering your passkey's calls in the person's sealed session. */
function homeBox(
  peer: string,
  host: string | null,
  answers: Record<string, (input: Record<string, unknown>) => unknown> = {},
) {
  const calls: { call: string; input: Record<string, unknown> }[] = [];
  const all: Record<string, (input: Record<string, unknown>) => unknown> = {
    'personalPasskey.begin': () => ({
      nonce: nonce(peer === LINDEN ? 'd' : 'f'),
      rpId: PERSONAL_PASSKEY_RP_ID,
      appliance: peer,
      host,
      user: { name: 'Mara Okafor' },
      excludeCredentialIds: [],
      timeoutMs: 120_000,
    }),
    'personalPasskey.record': () => ({ record: null, places: [] }),
    'personalPasskey.link': () => ({ way: HOME_WAY }),
    'personalPasskey.register': () => ({ way: HOME_WAY }),
    ...answers,
  };
  const home: Pick<HomeAppSession, 'call' | 'passkeyContext'> = {
    call: (async (call: string, input: Record<string, unknown>) => {
      calls.push({ call, input });
      const answer = all[call];
      if (!answer) throw new HomeBoxV2Error({ code: 'unknown_call', call } as never);
      return answer(input);
    }) as never,
    passkeyContext: () => ({ homeBoxPeerId: peer, appPeerId: HOME_KEY, nonce: 'EBESExQVFhcYGRobHB0eHw' }),
  };
  const of = (call: string) => calls.filter((c) => c.call === call).map((c) => c.input);
  return { home, of };
}

describe('your passkey on Home boxes', () => {
  it('links Whombats and Home boxes with one touch for the Whombat key, proving it on each Home box', async () => {
    const key = await generateIdentity();
    const { owner, record } = listOf([HOME]);
    const whombatHome = whombat(HOME, 'home.whombat.app');
    // The account's list comes through the Home box's own Link this time.
    const linden = homeBox(LINDEN, 'linden.whombat.app', {
      'personalPasskey.record': () => ({ record, places: [] }),
    });
    const { platform, seen } = authenticator({ handle: owner.userHandle });
    const done = await linkPersonalPasskey({
      targets: [
        { appliance: HOME, session: whombatHome.session },
        { kind: 'homebox', appliance: LINDEN, home: linden.home, name: 'Linden Lane' },
      ],
      platform,
      endpoint: key.peerId,
      endpointKey: key,
      name: 'Chrome',
    });
    expect(seen.get).toHaveLength(1);
    const items = [
      { appliance: HOME, nonce: nonce('a') },
      { appliance: LINDEN, nonce: nonce('d') },
    ];
    expect(seen.get[0]).toMatchObject({
      challenge: personalPasskeyLinkChallengeBase64url({ items, endpoint: key.peerId }),
    });
    const sent = linden.of('personalPasskey.link')[0] as {
      record: OwnerPasskeyRecord;
      endpoint: { peerId: string; proof: string };
    };
    // The Home box is a PeerId of the list like any Whombat.
    expect(verifyOwnerPasskey(sent.record, owner.userHandle)?.appliances).toEqual([HOME, LINDEN]);
    expect(sent.endpoint.peerId).toBe(key.peerId);
    const message = homePasskeyEndpointMessage({
      homeBoxPeerId: LINDEN,
      appPeerId: HOME_KEY,
      nonce: 'EBESExQVFhcYGRobHB0eHw',
      endpoint: key.peerId,
    });
    expect(await key.privateKey.publicKey.verify(message, base64urlDecode(sent.endpoint.proof))).toBe(true);
    // The same proof came with the ask for the list.
    expect(linden.of('personalPasskey.record')[0]).toMatchObject({ endpoint: sent.endpoint });
    expect(done.outcomes).toMatchObject([
      { appliance: HOME, kind: 'linked' },
      { appliance: LINDEN, kind: 'linked', homeBox: true, passkey: null, way: HOME_WAY },
    ]);
  });

  it('links Home boxes alone with a touch for the app’s Home key, no proof needed', async () => {
    const { owner, record } = listOf([LINDEN]);
    const linden = homeBox(LINDEN, null, { 'personalPasskey.record': () => ({ record, places: [] }) });
    const orchard = homeBox(ORCHARD, 'orchard.whombat.app');
    const { platform, seen } = authenticator({ handle: owner.userHandle });
    const done = await linkPersonalPasskey({
      targets: [
        { kind: 'homebox', appliance: LINDEN, home: linden.home },
        { kind: 'homebox', appliance: ORCHARD, home: orchard.home },
      ],
      platform,
      endpoint: null,
      name: 'Pixel 9',
    });
    const items = [
      { appliance: LINDEN, nonce: nonce('d') },
      { appliance: ORCHARD, nonce: nonce('f') },
    ];
    expect(seen.get[0]).toMatchObject({
      challenge: personalPasskeyLinkChallengeBase64url({ items, endpoint: HOME_KEY }),
    });
    expect(orchard.of('personalPasskey.link')[0]).not.toHaveProperty('endpoint');
    expect(done.list.record.appliances).toEqual([LINDEN, ORCHARD]);
    expect(done.list.places).toEqual([{ appliance: ORCHARD, host: 'orchard.whombat.app' }]);
  });

  it('leaves a Home box out of a touch for the Whombat key it can’t prove, and says a refusal in a passkey’s words', async () => {
    const { owner, record } = listOf([HOME]);
    const whombatHome = whombat(HOME, 'home.whombat.app', {
      'personalPasskey.record': () => ok({ record, places: [] }),
    });
    const linden = homeBox(LINDEN, null);
    const orchard = homeBox(ORCHARD, null, {
      'personalPasskey.begin': () => {
        throw new HomeBoxV2Error({ code: 'unreachable', since: '2026-12-09T10:00:00Z' });
      },
    });
    const { platform } = authenticator({ handle: owner.userHandle });
    const done = await linkPersonalPasskey({
      targets: [
        { appliance: HOME, session: whombatHome.session },
        { kind: 'homebox', appliance: LINDEN, home: linden.home },
        { kind: 'homebox', appliance: ORCHARD, home: orchard.home },
      ],
      platform,
      endpoint: ME,
      name: 'Chrome',
    });
    expect(done.outcomes).toMatchObject([
      { kind: 'linked' },
      { kind: 'failed', reason: 'unsupported', homeBox: true },
      { kind: 'offline', homeBox: true },
    ]);
    expect(linden.of('personalPasskey.link')).toHaveLength(0);
  });

  it('makes one on a Home box for the app’s Home key, its list naming the Home box', async () => {
    const linden = homeBox(LINDEN, null);
    const { platform, seen } = authenticator({ prfAtCreate: true });
    const made = await makePersonalPasskeyOnHome({
      home: linden.home,
      platform,
      appliance: LINDEN,
      name: 'Pixel 9',
    });
    expect((seen.create[0] as { challenge: string }).challenge).toBe(
      personalPasskeyRegisterChallengeBase64url({ nonce: nonce('d'), appliance: LINDEN, endpoint: HOME_KEY }),
    );
    const sent = linden.of('personalPasskey.register')[0] as {
      record: OwnerPasskeyRecord;
      places: unknown[];
    };
    expect(verifyOwnerPasskey(sent.record, sent.record.userHandle)?.appliances).toEqual([LINDEN]);
    expect(sent.places).toEqual([]);
    expect(made.way).toEqual(HOME_WAY);
  });
});

describe('signing in at Home boxes with the touch made at the account', () => {
  const touch = () => {
    const { owner, record } = listOf([HOME, LINDEN, ORCHARD]);
    const { platform } = authenticator({ handle: owner.userHandle });
    return { owner, record, platform };
  };
  const places = [
    { appliance: HOME, host: 'home.whombat.app' },
    { appliance: LINDEN, host: 'linden.whombat.app' },
    { appliance: ORCHARD, host: 'orchard.whombat.app' },
  ];
  const run = async (input: {
    homeBoxes?: string[];
    known?: string[];
    enroll: (appliance: string) => Promise<ApplianceSession | null>;
    homeOpens: (box: string) => boolean;
    withPlaces?: typeof places;
  }) => {
    const { record, platform } = touch();
    const raw = await platform.get({ challenge: 'x', rpId: 'app.whombat.com' } as never);
    const response = (await import('./passkeys')).canonicalAssertion(raw);
    const asked: { whombat: string[]; home: { box: string; host: string | null; nonce: string }[] } = {
      whombat: [],
      home: [],
    };
    const home: PersonalHomeSignIn = {
      known: input.known ?? [],
      open: async (target) => {
        asked.home.push({ box: target.box, host: target.host, nonce: target.nonce });
        return input.homeOpens(target.box)
          ? { kind: 'open', name: 'Linden Lane' }
          : { kind: 'refused', reason: 'invalid' };
      },
    };
    const done = await enrollPersonalPasskeyList({
      list: {
        record,
        places: input.withPlaces ?? places,
        ...(input.homeBoxes && { homeBoxes: input.homeBoxes }),
      },
      nonce: nonce('e'),
      response,
      prf: null,
      endpoint: { label: 'Pixel 9', platform: 'android' },
      openEnroll: async ({ appliance }) => {
        asked.whombat.push(appliance);
        return input.enroll(appliance);
      },
      home,
    });
    return { done, asked };
  };
  const whombatOpen = async () =>
    whombat(HOME, 'home.whombat.app', { 'enroll.passkey': () => ok(enrolled) }).session;

  it('goes by control’s word for which boxes are Home boxes, with the same nonce', async () => {
    const { done, asked } = await run({
      homeBoxes: [LINDEN, ORCHARD],
      enroll: whombatOpen,
      homeOpens: (box) => box === LINDEN,
    });
    expect(asked.whombat).toEqual([HOME]);
    expect(asked.home.map((h) => h.box).sort()).toEqual([LINDEN, ORCHARD].sort());
    expect(asked.home[0]?.nonce).toBe(nonce('e'));
    expect(done.outcomes).toMatchObject([
      { appliance: HOME, kind: 'open' },
      { appliance: LINDEN, kind: 'open', homeBox: true, homeName: 'Linden Lane', backupKey: null },
      { appliance: ORCHARD, kind: 'refused', homeBox: true },
    ]);
    expect(done.list.homeBoxes).toEqual([LINDEN, ORCHARD]);
  });

  it('without control’s word, takes the Home boxes this device keeps as in already', async () => {
    const { done, asked } = await run({ known: [LINDEN], enroll: whombatOpen, homeOpens: () => true });
    expect(asked.whombat.sort()).toEqual([HOME, ORCHARD].sort());
    expect(asked.home.map((h) => h.box)).toEqual([]);
    expect(done.outcomes[1]).toMatchObject({
      appliance: LINDEN,
      kind: 'open',
      homeBox: true,
      enrolled: null,
    });
  });

  it('else asks a box as a Whombat first, and as a Home box only when that fails and its address is known', async () => {
    const { done, asked } = await run({
      enroll: async (appliance) =>
        appliance === HOME ? whombatOpen() : Promise.reject(new Error('not a Whombat')),
      homeOpens: (box) => box === LINDEN,
      withPlaces: places.filter((p) => p.appliance !== ORCHARD),
    });
    expect(asked.whombat.sort()).toEqual([HOME, LINDEN, ORCHARD].sort());
    // The Whombat that opened isn't asked again; the one without an address can't be.
    expect(asked.home.map((h) => h.box)).toEqual([LINDEN]);
    expect(done.outcomes).toMatchObject([
      { appliance: HOME, kind: 'open' },
      { appliance: LINDEN, kind: 'open', homeBox: true },
      { appliance: ORCHARD, kind: 'offline', noHost: true },
    ]);
    expect(done.list.homeBoxes).toEqual([LINDEN]);
  });
});

describe('bindYourKey', () => {
  const hint = {
    credentialId: CRED,
    ownerHandle: 'wo1:abc',
    rpId: 'app.whombat.com' as const,
    createdAt: '2026-12-10T10:00:00Z',
    appliancesCount: 1,
  };
  const body = {
    credentialId: CRED,
    ownerHandle: 'wo1:abc',
    issuedAt: 1_700_000_000_000,
    proof: 'A'.repeat(86),
  };

  it('retries on passkey_unknown until the box background push lands at Control', async () => {
    const slept: number[] = [];
    const setYourKey = vi
      .fn()
      .mockRejectedValueOnce(new ControlError('not_found', 'Not known yet', {}, 'passkey_unknown'))
      .mockRejectedValueOnce(new ControlError('not_found', 'Not known yet', {}, 'passkey_unknown'))
      .mockResolvedValueOnce(hint);

    const saved = await bindYourKey({ setYourKey }, body, {
      delaysMs: [10, 20, 30],
      sleep: async (ms) => {
        slept.push(ms);
      },
    });

    expect(saved).toEqual(hint);
    expect(setYourKey).toHaveBeenCalledTimes(3);
    expect(slept).toEqual([10, 20]);
  });

  it('stops immediately without retrying on non-passkey_unknown errors', async () => {
    const slept: number[] = [];
    const setYourKey = vi
      .fn()
      .mockRejectedValue(new ControlError('signed_out', 'Bad proof', {}, 'passkey_invalid'));

    const saved = await bindYourKey({ setYourKey }, body, {
      delaysMs: [10, 20],
      sleep: async (ms) => {
        slept.push(ms);
      },
    });

    expect(saved).toBeNull();
    expect(setYourKey).toHaveBeenCalledTimes(1);
    expect(slept).toEqual([]);
  });
});
