import { utf8ToBytes } from '@whombat/core/audit';
import { describe, expect, it } from 'vitest';
import { BoxKind, LINK_DEVICE_OPS } from './device/link.js';
import { DEVICE_OPS } from './device/ops.js';
import { DeviceRegistration, registrationSigningBytes, verifyRegistration } from './device/provisioning.js';
import { LinkAccount, LinkedBox, LinkLookup } from './link.js';

// The `valid` registration of contracts/vectors/signed.json, with its two real proofs.
const registration = {
  env: 'dev',
  hardwareSerial: 'WB1-000123',
  model: 'wb-mini-1',
  managementPublicKey: '9db5f1d6ae75c986bfce3b033e83ccb57ada06f7116f7f0561b0b05380fb5823',
  contentPeerId: '12D3KooWKsPW9THXCD1Hx3RXZ4JRcitzLuxcFyxV8UoF6evGdooe',
  contentPublicKey: '955b1ee2069fa12dc851eea952b2ed046c292beebcbfa716d0a1cab52c3cec79',
  provisionedAt: 1_790_000_000,
  proof:
    '35c9fe3b9b26772de71dbe4bc72362188737a2c6187c5cac794a2362a813c692443ff50b431312fdd44f64431f124ed824969eae43dc38984c1300bb61723d09',
  contentProof:
    '96220a8bb8fb8f98267b6b03e5935c112dff7e8d370941c1c88ad9f97f4533e9db8107f814d30c829de9ede3057ccc7e0d82508299ca3b1fdac0f6508130280a',
} as const;

// The bytes both proofs sign, as every manager and control has signed and checked them since the first release.
const SIGNED_BYTES = utf8ToBytes(
  '{"contentPeerId":"12D3KooWKsPW9THXCD1Hx3RXZ4JRcitzLuxcFyxV8UoF6evGdooe",' +
    '"contentPublicKey":"955b1ee2069fa12dc851eea952b2ed046c292beebcbfa716d0a1cab52c3cec79","env":"dev",' +
    '"hardwareSerial":"WB1-000123",' +
    '"managementPublicKey":"9db5f1d6ae75c986bfce3b033e83ccb57ada06f7116f7f0561b0b05380fb5823",' +
    '"model":"wb-mini-1","provisionedAt":1790000000,"purpose":"whombat-device-registration/v1"}',
);

const linked = {
  device: 'dev_home',
  name: 'Our house',
  state: 'on',
  since: 1_790_000_000,
  graceEndsAt: null,
  label: null,
  host: null,
  lastSeenAt: null,
} as const;

describe('box kind (4.23)', () => {
  it('is a Whombat or a Home box, nothing else', () => {
    expect(BoxKind.options).toEqual(['whombat', 'homebox']);
    expect(BoxKind.safeParse('home').success).toBe(false);
    expect(BoxKind.safeParse('house').success).toBe(false);
  });

  it('link.begin takes either kind beside the registration, and none from an older box', () => {
    const body = DEVICE_OPS['link.begin'].body;
    expect(DEVICE_OPS['link.begin']).toBe(LINK_DEVICE_OPS['link.begin']);
    expect(body.safeParse({ registration }).success).toBe(true);
    expect(body.safeParse({ registration, kind: 'whombat' }).success).toBe(true);
    expect(body.safeParse({ registration, kind: 'homebox', name: 'Our house', ownNames: true }).success).toBe(
      true,
    );
    expect(body.safeParse({ registration, kind: 'home' }).success).toBe(false);
    expect(body.safeParse({ registration, kind: null }).success).toBe(false);
  });

  it('leaves the signed registration bytes and proofs as they are', () => {
    expect(registrationSigningBytes(registration)).toEqual(SIGNED_BYTES);
    const parsed = DEVICE_OPS['link.begin'].body.parse({ registration, kind: 'homebox' });
    expect(parsed.registration).toEqual(registration);
    expect(registrationSigningBytes(parsed.registration)).toEqual(SIGNED_BYTES);
    expect(verifyRegistration(parsed.registration)).toBe(true);
  });

  it('never rides inside the registration', () => {
    expect(DeviceRegistration.safeParse({ ...registration, kind: 'homebox' }).success).toBe(false);
  });

  it('shows in the account’s box list and on the link page, absent from an older control', () => {
    expect(LinkedBox.parse({ ...linked, kind: 'homebox' }).kind).toBe('homebox');
    expect(LinkedBox.parse(linked).kind).toBeUndefined();
    expect(LinkedBox.safeParse({ ...linked, kind: 'house' }).success).toBe(false);
    const account = LinkAccount.parse({
      plan: {
        state: 'active',
        trialEndsAt: null,
        currentPeriodEnd: 1_792_000_000,
        cancelAtPeriodEnd: false,
        trialAvailable: false,
        boxes: 2,
      },
      boxes: [
        { ...linked, kind: 'homebox' },
        { ...linked, device: 'dev_study', name: 'Study', kind: 'whombat' },
      ],
    });
    expect(account.boxes.map((b) => b.kind)).toEqual(['homebox', 'whombat']);
    const lookup = {
      code: 'KXQM-TRVW',
      name: 'Our house',
      expiresAt: 1_790_000_900,
      linked: false,
      trial: true,
    };
    expect(LinkLookup.parse({ ...lookup, kind: 'homebox' }).kind).toBe('homebox');
    expect(LinkLookup.parse(lookup).kind).toBeUndefined();
  });
});
