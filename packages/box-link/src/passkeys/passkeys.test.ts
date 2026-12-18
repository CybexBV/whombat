import {
  createHash,
  createSign,
  sign as cryptoSign,
  generateKeyPairSync,
  type KeyObject,
  randomBytes,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { HOME_PASSKEY_RP_IDS, homePasskeyChallenge } from '@whombat/home-api/v2';
import {
  HOSTED_APP_ORIGIN,
  HOSTED_APP_RP_ID,
  newPasskeyOwner,
  PASSKEY_ANDROID_ORIGINS,
  PERSONAL_PASSKEY_IOS_ORIGIN,
  PERSONAL_PASSKEY_RP_ID,
  personalPasskeyLinkChallengeBase64url,
  personalPasskeyRegisterChallengeBase64url,
  sealPasskeyOwner,
  signOwnerPasskey,
} from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  boxPasskeyOrigins,
  buildStepUpOptions,
  homePasskeyOrigins,
  isPersonalPasskeyLinkTouch,
  PasskeyCheckError,
  PasskeyFailureWindow,
  passkeyCounterMoved,
  personalPasskeyHostedOrigins,
  personalPasskeyOriginsFor,
  personalPasskeyRpIdForSession,
  verifyHomePasskeyAssertion,
  verifyHomePasskeyRegistration,
  verifyPasskeyAssertion,
  verifyPasskeyRegistration,
  verifyPersonalPasskeyAssertion,
  verifyPersonalPasskeyLink,
  verifyPersonalPasskeyRegistration,
} from './index';

const b64u = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64url');
const sha256 = (bytes: Uint8Array | string) => new Uint8Array(createHash('sha256').update(bytes).digest());
const FLAG = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40 } as const;

class TestAuthenticator {
  readonly credentialId = new Uint8Array(randomBytes(16));
  readonly alg: 'es256' | 'eddsa';
  private readonly privateKey: KeyObject;
  private readonly cose: Uint8Array;
  counter: number;
  synced: boolean;
  userHandle: string | null = null;

  constructor(options: { alg?: 'es256' | 'eddsa'; counter?: number; synced?: boolean } = {}) {
    this.alg = options.alg ?? 'es256';
    if (this.alg === 'eddsa') {
      const { privateKey, publicKey } = generateKeyPairSync('ed25519');
      this.privateKey = privateKey;
      const jwk = publicKey.export({ format: 'jwk' });
      this.cose = isoCBOR.encode(
        new Map<number, number | Uint8Array>([
          [1, 1], // OKP
          [3, -8], // EdDSA
          [-1, 6], // Ed25519
          [-2, new Uint8Array(Buffer.from(jwk.x as string, 'base64url'))],
        ]),
      );
    } else {
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      this.privateKey = privateKey;
      const jwk = publicKey.export({ format: 'jwk' });
      this.cose = isoCBOR.encode(
        new Map<number, number | Uint8Array>([
          [1, 2], // EC2
          [3, -7], // ES256
          [-1, 1], // P-256
          [-2, new Uint8Array(Buffer.from(jwk.x as string, 'base64url'))],
          [-3, new Uint8Array(Buffer.from(jwk.y as string, 'base64url'))],
        ]),
      );
    }
    this.counter = options.counter ?? 0;
    this.synced = options.synced ?? false;
  }

  get id(): string {
    return b64u(this.credentialId);
  }

  get publicKey(): string {
    return b64u(this.cose);
  }

  private authData(rpId: string, flags: number, attested: boolean): Uint8Array {
    const head = Buffer.alloc(37);
    Buffer.from(sha256(rpId)).copy(head, 0);
    head[32] = flags;
    head.writeUInt32BE(this.counter >>> 0, 33);
    if (!attested) return new Uint8Array(head);
    const len = Buffer.alloc(2);
    len.writeUInt16BE(this.credentialId.length);
    return new Uint8Array(
      Buffer.concat([head, Buffer.alloc(16), len, Buffer.from(this.credentialId), Buffer.from(this.cose)]),
    );
  }

  create(o: {
    rpId: string;
    origin: string;
    challenge: string;
    userId?: string;
    uv?: boolean;
    type?: string;
  }) {
    this.userHandle = o.userId ?? null;
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: o.type ?? 'webauthn.create',
        challenge: o.challenge,
        origin: o.origin,
        crossOrigin: false,
      }),
    );
    let flags = FLAG.UP | FLAG.AT;
    if (o.uv !== false) flags |= FLAG.UV;
    if (this.synced) flags |= FLAG.BE | FLAG.BS;
    const authData = this.authData(o.rpId, flags, true);
    const attestationObject = isoCBOR.encode(
      new Map<string, string | Uint8Array | Map<string, string>>([
        ['fmt', 'none'],
        ['attStmt', new Map<string, string>()],
        ['authData', authData],
      ]),
    );
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key' as const,
      response: {
        clientDataJSON: b64u(clientDataJSON),
        attestationObject: b64u(attestationObject),
        transports: ['internal'],
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform' as const,
    };
  }

  get(o: {
    rpId: string;
    origin: string;
    challenge: string;
    uv?: boolean;
    userHandle?: string | null;
    step?: number;
    type?: string;
  }) {
    if (o.step !== undefined) this.counter += o.step;
    else if (this.counter > 0) this.counter += 1;
    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: o.type ?? 'webauthn.get',
        challenge: o.challenge,
        origin: o.origin,
        crossOrigin: false,
      }),
    );
    let flags = FLAG.UP;
    if (o.uv !== false) flags |= FLAG.UV;
    if (this.synced) flags |= FLAG.BE | FLAG.BS;
    const authData = this.authData(o.rpId, flags, false);
    const signedData = Buffer.concat([Buffer.from(authData), Buffer.from(sha256(clientDataJSON))]);
    const signature =
      this.alg === 'eddsa'
        ? new Uint8Array(cryptoSign(null, signedData, this.privateKey))
        : new Uint8Array(createSign('SHA256').update(signedData).sign(this.privateKey));
    const userHandle = o.userHandle === undefined ? this.userHandle : o.userHandle;
    return {
      id: this.id,
      rawId: this.id,
      type: 'public-key' as const,
      response: {
        clientDataJSON: b64u(clientDataJSON),
        authenticatorData: b64u(authData),
        signature: b64u(signature),
        ...(userHandle ? { userHandle } : {}),
      },
      clientExtensionResults: {},
      authenticatorAttachment: 'platform' as const,
    };
  }
}

const BOX_PEER = '12D3KooWBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBoxBox11';
const APP_PEER = '12D3KooWAppAppAppAppAppAppAppAppAppAppAppAppAppApp22';
const OWN_HOST = 'quiet-otter-lamp.whombat.app';
const OWN_ORIGIN = `https://${OWN_HOST}`;

describe('core WebAuthn passkey checks', () => {
  it('enforces counter progression, failure windows, and step-up option building', () => {
    expect(passkeyCounterMoved(0, 0)).toBe(true);
    expect(passkeyCounterMoved(0, 1)).toBe(true);
    expect(passkeyCounterMoved(3, 4)).toBe(true);
    expect(passkeyCounterMoved(3, 3)).toBe(false);
    expect(passkeyCounterMoved(3, 0)).toBe(false);

    let now = 1_000;
    const window = new PasskeyFailureWindow({ maxPerWindow: 2, windowMs: 1_000, now: () => now });
    expect(window.limited('peer-a')).toBe(false);
    window.record('peer-a');
    window.record('peer-a');
    expect(window.limited('peer-a')).toBe(true);
    now += 1_001;
    expect(window.limited('peer-a')).toBe(false);

    expect(
      buildStepUpOptions({ challenge: 'abc', rpId: HOSTED_APP_RP_ID, credentials: [], timeout: 60_000 }),
    ).toBeNull();
    const opts = buildStepUpOptions({
      challenge: 'abc',
      rpId: HOSTED_APP_RP_ID,
      credentials: [{ id: 'cred1', transports: ['internal'] }],
      timeout: 60_000,
    });
    expect(opts).toMatchObject({ rpId: HOSTED_APP_RP_ID, userVerification: 'required', timeout: 60_000 });
  });

  it('verifies ES256 and EdDSA registrations and assertions and rejects UV/origin/challenge/counter failures', async () => {
    for (const alg of ['es256', 'eddsa'] as const) {
      const auth = new TestAuthenticator({ alg, counter: 1, synced: true });
      const challenge = b64u(randomBytes(32));
      const reg = await verifyPasskeyRegistration({
        response: auth.create({ rpId: HOSTED_APP_RP_ID, origin: HOSTED_APP_ORIGIN, challenge, userId: 'u1' }),
        expectedChallenge: challenge,
        expectedOrigin: HOSTED_APP_ORIGIN,
        expectedRPID: HOSTED_APP_RP_ID,
      });
      expect(reg.credentialId).toBe(auth.id);
      expect(reg.backupEligible).toBe(true);

      const authChallenge = b64u(randomBytes(32));
      const ok = await verifyPasskeyAssertion({
        response: auth.get({ rpId: HOSTED_APP_RP_ID, origin: HOSTED_APP_ORIGIN, challenge: authChallenge }),
        credential: {
          id: reg.credentialId,
          publicKey: reg.publicKey,
          counter: reg.counter,
          backupEligible: true,
        },
        expectedChallenge: authChallenge,
        expectedOrigin: HOSTED_APP_ORIGIN,
        expectedRPID: HOSTED_APP_RP_ID,
        checkUserHandle: 'u1',
      });
      expect(ok.newCounter).toBe(2);
      expect(ok.synced).toBe(true);

      // Missing UV fails with a typed reason.
      await expect(
        verifyPasskeyAssertion({
          response: auth.get({
            rpId: HOSTED_APP_RP_ID,
            origin: HOSTED_APP_ORIGIN,
            challenge: authChallenge,
            uv: false,
          }),
          credential: { id: reg.credentialId, publicKey: reg.publicKey, counter: ok.newCounter },
          expectedChallenge: authChallenge,
          expectedOrigin: HOSTED_APP_ORIGIN,
          expectedRPID: HOSTED_APP_RP_ID,
        }),
      ).rejects.toMatchObject({ name: 'PasskeyCheckError', reason: 'user_verification_failed' });

      // Wrong origin fails with origin_mismatch.
      await expect(
        verifyPasskeyAssertion({
          response: auth.get({
            rpId: HOSTED_APP_RP_ID,
            origin: 'https://other.example.com',
            challenge: authChallenge,
          }),
          credential: { id: reg.credentialId, publicKey: reg.publicKey, counter: ok.newCounter },
          expectedChallenge: authChallenge,
          expectedOrigin: HOSTED_APP_ORIGIN,
          expectedRPID: HOSTED_APP_RP_ID,
        }),
      ).rejects.toMatchObject({ name: 'PasskeyCheckError', reason: 'origin_mismatch' });

      // Wrong RP ID hash fails with rp_id_mismatch.
      await expect(
        verifyPasskeyAssertion({
          response: auth.get({
            rpId: PERSONAL_PASSKEY_RP_ID,
            origin: HOSTED_APP_ORIGIN,
            challenge: authChallenge,
          }),
          credential: { id: reg.credentialId, publicKey: reg.publicKey, counter: ok.newCounter },
          expectedChallenge: authChallenge,
          expectedOrigin: HOSTED_APP_ORIGIN,
          expectedRPID: HOSTED_APP_RP_ID,
        }),
      ).rejects.toMatchObject({ name: 'PasskeyCheckError', reason: 'rp_id_mismatch' });

      // Replayed counter fails with counter_replay.
      await expect(
        verifyPasskeyAssertion({
          response: auth.get({
            rpId: HOSTED_APP_RP_ID,
            origin: HOSTED_APP_ORIGIN,
            challenge: authChallenge,
            step: 0,
          }),
          credential: { id: reg.credentialId, publicKey: reg.publicKey, counter: auth.counter },
          expectedChallenge: authChallenge,
          expectedOrigin: HOSTED_APP_ORIGIN,
          expectedRPID: HOSTED_APP_RP_ID,
        }),
      ).rejects.toMatchObject({ name: 'PasskeyCheckError', reason: 'counter_replay' });
    }
  });
});

describe('Whombat box and personal passkey checks', () => {
  it('computes strict RP IDs and origins per session transport', () => {
    expect(boxPasskeyOrigins(OWN_HOST)).toEqual([OWN_ORIGIN, ...PASSKEY_ANDROID_ORIGINS]);
    expect(personalPasskeyHostedOrigins('https://dev.whombat.test/app')).toEqual([
      HOSTED_APP_ORIGIN,
      'https://dev.whombat.test',
    ]);
    expect(personalPasskeyOriginsFor({ rpId: HOSTED_APP_RP_ID, hosts: [OWN_HOST] })).toEqual([
      HOSTED_APP_ORIGIN,
      ...PASSKEY_ANDROID_ORIGINS,
    ]);
    expect(personalPasskeyOriginsFor({ rpId: PERSONAL_PASSKEY_RP_ID, hosts: [OWN_HOST] })).toEqual([
      OWN_ORIGIN,
      PERSONAL_PASSKEY_IOS_ORIGIN,
      ...PASSKEY_ANDROID_ORIGINS,
    ]);
    expect(
      personalPasskeyRpIdForSession({
        ownHost: OWN_HOST,
        transport: { via: 'direct', page: { origin: HOSTED_APP_ORIGIN, secureContext: true } },
      }),
    ).toBe(HOSTED_APP_RP_ID);
    expect(
      personalPasskeyRpIdForSession({
        ownHost: OWN_HOST,
        transport: { via: 'direct', page: { origin: OWN_ORIGIN, secureContext: true } },
      }),
    ).toBe(PERSONAL_PASSKEY_RP_ID);
  });

  it('verifies personal passkey registration, assertion, link, and record touch', async () => {
    const auth = new TestAuthenticator({ synced: true });
    const owner = newPasskeyOwner();
    const prf = new Uint8Array(randomBytes(32));
    const nonce = randomBytes(32).toString('hex');
    const record = signOwnerPasskey(
      {
        kind: 'whombat.owner-passkey/1',
        credentialId: auth.id,
        userHandle: owner.userHandle,
        publicKey: auth.publicKey,
        revision: 1,
        appliances: [BOX_PEER],
        sealedSeed: sealPasskeyOwner(owner.seed, prf, auth.id),
      },
      owner.seed,
    );

    const regChallenge = personalPasskeyRegisterChallengeBase64url({
      nonce,
      appliance: BOX_PEER,
      endpoint: APP_PEER,
    });
    const registered = await verifyPersonalPasskeyRegistration({
      response: auth.create({
        rpId: PERSONAL_PASSKEY_RP_ID,
        origin: OWN_ORIGIN,
        challenge: regChallenge,
        userId: owner.userHandle,
      }),
      record,
      nonce,
      rpId: PERSONAL_PASSKEY_RP_ID,
      appliancePeerId: BOX_PEER,
      endpointPeerId: APP_PEER,
      hosts: [OWN_HOST],
    });
    expect(registered.registration.credentialId).toBe(auth.id);

    const enrollChallenge = b64u(randomBytes(32));
    const asserted = await verifyPersonalPasskeyAssertion({
      response: auth.get({ rpId: PERSONAL_PASSKEY_RP_ID, origin: OWN_ORIGIN, challenge: enrollChallenge }),
      credential: {
        id: auth.id,
        publicKey: registered.registration.publicKey,
        counter: 0,
        rpId: PERSONAL_PASSKEY_RP_ID,
        userHandle: owner.userHandle,
        ownerHandle: owner.userHandle,
        backupEligible: true,
      },
      challenge: enrollChallenge,
      hosts: [OWN_HOST],
    });
    expect(asserted.rpId).toBe(PERSONAL_PASSKEY_RP_ID);

    const items = [{ appliance: BOX_PEER, nonce }];
    const linkResponse = auth.get({
      rpId: PERSONAL_PASSKEY_RP_ID,
      origin: OWN_ORIGIN,
      challenge: personalPasskeyLinkChallengeBase64url({ items, endpoint: APP_PEER }),
    });
    expect(
      isPersonalPasskeyLinkTouch({
        items,
        endpointPeerId: APP_PEER,
        response: linkResponse,
        hosts: [OWN_HOST],
      }),
    ).toBe(true);

    const linked = await verifyPersonalPasskeyLink({
      response: linkResponse,
      record,
      items,
      nonce,
      appliancePeerId: BOX_PEER,
      endpointPeerId: APP_PEER,
      hosts: [OWN_HOST],
    });
    expect(linked.assertion.rpId).toBe(PERSONAL_PASSKEY_RP_ID);
  });
});

describe('Home box passkey verification (no backup-key derivation path)', () => {
  it('verifies registrations and homePasskeyChallenge assertions on app.whombat.com and whombat.app', async () => {
    for (const rpId of HOME_PASSKEY_RP_IDS) {
      const origin = rpId === HOSTED_APP_RP_ID ? HOSTED_APP_ORIGIN : OWN_ORIGIN;
      const otherOrigin = rpId === HOSTED_APP_RP_ID ? PERSONAL_PASSKEY_IOS_ORIGIN : HOSTED_APP_ORIGIN;
      const auth = new TestAuthenticator({ alg: rpId === HOSTED_APP_RP_ID ? 'es256' : 'eddsa', counter: 2 });
      const personHandle = b64u(randomBytes(16));
      const regChallenge = b64u(randomBytes(32));

      const reg = await verifyHomePasskeyRegistration({
        response: auth.create({ rpId, origin, challenge: regChallenge, userId: personHandle }),
        expectedChallenge: regChallenge,
        rpId,
        ownHosts: [OWN_HOST],
      });
      expect(reg.credentialId).toBe(auth.id);
      expect(reg.rpId).toBe(rpId);

      // Cross-RP origin is refused on registration.
      await expect(
        verifyHomePasskeyRegistration({
          response: auth.create({ rpId, origin: otherOrigin, challenge: regChallenge, userId: personHandle }),
          expectedChallenge: regChallenge,
          rpId,
          ownHosts: [OWN_HOST],
        }),
      ).rejects.toBeInstanceOf(PasskeyCheckError);

      // Home API 2 session challenge (Uint8Array) works directly on assertion without any backup-key or PRF path.
      const nonce = b64u(randomBytes(16));
      const sessionChallengeBytes = homePasskeyChallenge({
        homeBoxPeerId: BOX_PEER,
        appPeerId: APP_PEER,
        nonce,
      });
      const assertion = auth.get({
        rpId,
        origin,
        challenge: b64u(sessionChallengeBytes),
      });
      const verified = await verifyHomePasskeyAssertion({
        response: assertion,
        stored: {
          credentialId: reg.credentialId,
          rpId: reg.rpId,
          publicKey: reg.publicKeyBase64url,
          signCount: reg.counter,
        },
        expectedChallenge: sessionChallengeBytes,
        expectedUserHandle: personHandle,
        ownHosts: [OWN_HOST],
      });
      expect(verified.newCounter).toBe(3);
      expect(verified.rpId).toBe(rpId);

      // Works without expectedUserHandle too (when the caller matches by credential ID alone).
      const nonce2 = b64u(randomBytes(16));
      const challenge2 = homePasskeyChallenge({
        homeBoxPeerId: BOX_PEER,
        appPeerId: APP_PEER,
        nonce: nonce2,
      });
      const verifiedWithoutHandle = await verifyHomePasskeyAssertion({
        response: auth.get({ rpId, origin, challenge: b64u(challenge2), userHandle: null }),
        stored: {
          credentialId: reg.credentialId,
          rpId: reg.rpId,
          publicKey: reg.publicKeyBase64url,
          signCount: verified.newCounter,
        },
        expectedChallenge: challenge2,
        ownHosts: [OWN_HOST],
      });
      expect(verifiedWithoutHandle.newCounter).toBe(4);

      // Wrong appPeerId in challenge is refused.
      const wrongChallenge = homePasskeyChallenge({
        homeBoxPeerId: BOX_PEER,
        appPeerId: BOX_PEER,
        nonce: nonce2,
      });
      await expect(
        verifyHomePasskeyAssertion({
          response: auth.get({ rpId, origin, challenge: b64u(challenge2) }),
          stored: {
            credentialId: reg.credentialId,
            rpId: reg.rpId,
            publicKey: reg.publicKeyBase64url,
            signCount: verifiedWithoutHandle.newCounter,
          },
          expectedChallenge: wrongChallenge,
          ownHosts: [OWN_HOST],
        }),
      ).rejects.toBeInstanceOf(PasskeyCheckError);
    }
  });

  it('has no backup-key derivation dependency or code in the shared passkey modules', () => {
    expect(homePasskeyOrigins({ rpId: HOSTED_APP_RP_ID })).toEqual([
      HOSTED_APP_ORIGIN,
      ...PASSKEY_ANDROID_ORIGINS,
    ]);
    expect(homePasskeyOrigins({ rpId: HOSTED_APP_RP_ID, appsOnly: true })).toEqual([
      HOSTED_APP_ORIGIN,
      ...PASSKEY_ANDROID_ORIGINS,
    ]);
    expect(homePasskeyOrigins({ rpId: PERSONAL_PASSKEY_RP_ID })).toEqual([
      PERSONAL_PASSKEY_IOS_ORIGIN,
      ...PASSKEY_ANDROID_ORIGINS,
    ]);
    for (const file of ['checks.ts', 'origins.ts', 'personal.ts', 'home.ts']) {
      const src = readFileSync(join(import.meta.dirname, file), 'utf8').replace(
        /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
        '',
      );
      expect(src).not.toMatch(
        /core\/backup|backup-key|kitKeyFromPrf|sealKitWithKey|kitEnvelopes|kitCredentials/,
      );
    }
  });
});
