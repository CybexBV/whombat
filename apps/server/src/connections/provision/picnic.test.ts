/**
 * Sign in once for Picnic (docs/decisions/picnic.md): email + MD5 password login, automatic SMS 2FA code trigger,
 * challenge-preserving OTP retry, final upgraded `x-picnic-auth` token, wrong password and edge-throttle handling.
 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { picnicAcceptLanguage, picnicDeviceId, provisionPicnic } from './picnic';
import {
  networkInput,
  PASSWORD,
  refusalOf,
  type SeenRequest,
  type StubReply,
  type StubServer,
  startStub,
} from './testing-network';

const EMAIL = 'shopper@example.com';
const MD5_PW = createHash('md5').update(PASSWORD, 'utf8').digest('hex');

const knobs = {
  require2fa: true,
  otp: '654321',
  provisionalToken: 'prov-token-1',
  finalToken: 'final-token-99',
  edge403: false,
  rateLimited: false,
  expiredChallenge: false,
  smsRequested: 0,
};

function picnicStub(req: SeenRequest): StubReply {
  if (knobs.edge403) return { status: 403, body: '<html><body>Access Denied</body></html>' };
  if (knobs.rateLimited) return { status: 429, body: { error: { code: 'TOO_MANY_REQUESTS' } } };

  if (req.method === 'POST' && req.path === '/user/login') {
    const body = JSON.parse(req.body) as Record<string, unknown>;
    if (body.key !== EMAIL || body.secret !== MD5_PW || body.client_id !== 30100) {
      return {
        status: 401,
        body: { error: { code: 'AUTH_INVALID_CRED', message: `invalid ${String(body.secret)}` } },
      };
    }
    return {
      status: 200,
      headers: { 'x-picnic-auth': knobs.require2fa ? knobs.provisionalToken : knobs.finalToken },
      body: {
        user_id: 'usr-1',
        second_factor_authentication_required: knobs.require2fa,
        show_second_factor_authentication_intro: false,
      },
    };
  }

  if (req.method === 'POST' && req.path === '/user/2fa/generate') {
    if (req.headers['x-picnic-auth'] !== knobs.provisionalToken) {
      return { status: 401, body: { error: { code: 'UNAUTHORIZED' } } };
    }
    const body = JSON.parse(req.body) as Record<string, unknown>;
    if (body.channel !== 'SMS') return { status: 400, body: { error: { code: 'BAD_CHANNEL' } } };
    knobs.smsRequested += 1;
    return { status: 204, body: '' };
  }

  if (req.method === 'POST' && req.path === '/user/2fa/verify') {
    if (knobs.expiredChallenge || req.headers['x-picnic-auth'] !== knobs.provisionalToken) {
      return { status: 401, body: { error: { code: 'UNAUTHORIZED' } } };
    }
    const body = JSON.parse(req.body) as Record<string, unknown>;
    if (body.otp !== knobs.otp) {
      return { status: 400, body: { error: { code: 'OTP_NOT_VALID', message: 'Invalid OTP' } } };
    }
    return { status: 204, headers: { 'x-picnic-auth': knobs.finalToken }, body: '' };
  }

  return { status: 404, body: 'not found' };
}

describe('provisionPicnic', () => {
  let stub: StubServer;

  beforeAll(async () => {
    stub = await startStub(picnicStub);
  });
  afterAll(() => stub.close());
  beforeEach(() => {
    stub.requests.length = 0;
    knobs.require2fa = true;
    knobs.otp = '654321';
    knobs.provisionalToken = 'prov-token-1';
    knobs.finalToken = 'final-token-99';
    knobs.edge403 = false;
    knobs.rateLimited = false;
    knobs.expiredChallenge = false;
    knobs.smsRequested = 0;
  });

  const makeInput = (over: Parameters<typeof networkInput>[2] = {}) =>
    networkInput('picnic', stub, {
      account: EMAIL,
      password: PASSWORD,
      fields: { country: 'nl' },
      ...over,
    });

  it('derives a deterministic 16-hex-char device id per burrow and maps country Accept-Language', () => {
    const id = picnicDeviceId('whombat-12345678-90ab-cdef-1122-334455667788');
    expect(id).toMatch(/^[0-9A-F]{16}$/);
    expect(id).toBe(picnicDeviceId('whombat-12345678-90ab-cdef-1122-334455667788'));
    expect(picnicDeviceId('short')).toMatch(/^[0-9A-F]{16}$/);
    expect(picnicAcceptLanguage('nl')).toBe('nl');
    expect(picnicAcceptLanguage('de')).toBe('de');
    expect(picnicAcceptLanguage('fr')).toBe('fr');
    expect(picnicAcceptLanguage(undefined)).toBe('nl');
  });

  it('signs in directly when Picnic does not ask for a second factor', async () => {
    knobs.require2fa = false;
    const result = await provisionPicnic(makeInput());
    expect(result.secret).toBe(knobs.finalToken);
    expect(result.externalName).toBe(EMAIL);
    expect(result.fields).toEqual({});
    expect(stub.to('POST', '/user/login')).toHaveLength(1);
    expect(stub.to('POST', '/user/2fa/generate')).toHaveLength(0);
    const headers = stub.to('POST', '/user/login')[0]?.headers;
    expect(headers?.['user-agent']).toContain('okhttp/');
    expect(headers?.['x-picnic-did']).toMatch(/^[0-9A-F]{16}$/);
    expect(headers?.['accept-language']).toBe('nl');
  });

  it('triggers SMS 2FA, preserves the challenge on a wrong code, and returns the upgraded token on verify', async () => {
    // Round 1: login triggers SMS and hands back provisional token as challenge.
    const step1 = await refusalOf(provisionPicnic(makeInput({ fields: { country: 'de' } })));
    expect(step1.code).toBe('second_factor_needed');
    expect(step1.challenge).toBe(knobs.provisionalToken);
    expect(knobs.smsRequested).toBe(1);
    expect(stub.to('POST', '/user/login')[0]?.headers['accept-language']).toBe('de');

    // Wrong code: does NOT re-send SMS and keeps the same challenge so a typo can be fixed.
    const typo = await refusalOf(provisionPicnic(makeInput({ code: '000 000', challenge: step1.challenge })));
    expect(typo.code).toBe('sign_in_refused');
    expect(typo.reason).toBe('code');
    expect(typo.challenge).toBe(knobs.provisionalToken);
    expect(knobs.smsRequested).toBe(1);

    // Round 2: right code with spaces stripped upgrades to final token without re-calling login.
    const done = await provisionPicnic(makeInput({ code: '654 321', challenge: typo.challenge }));
    expect(done.secret).toBe(knobs.finalToken);
    expect(done.externalName).toBe(EMAIL);
    expect(stub.to('POST', '/user/login')).toHaveLength(1);
    expect(stub.to('POST', '/user/2fa/verify')).toHaveLength(2);
  });

  it('refuses wrong passwords without leaking the password or its MD5 hash', async () => {
    const err = await refusalOf(provisionPicnic(makeInput({ password: 'wrong-password' })));
    expect(err.code).toBe('sign_in_refused');
    expect(err.reason).toBe('password');
    expect(err.message).not.toContain('wrong-password');
    expect(err.message).not.toContain(MD5_PW);
  });

  it('treats HTML 403 edge blocks and 429 responses as temporary lockouts instead of bad passwords', async () => {
    knobs.edge403 = true;
    const blocked = await refusalOf(provisionPicnic(makeInput()));
    expect(blocked.code).toBe('sign_in_refused');
    expect(blocked.reason).toBe('locked');

    knobs.edge403 = false;
    knobs.rateLimited = true;
    const limited = await refusalOf(provisionPicnic(makeInput()));
    expect(limited.code).toBe('sign_in_refused');
    expect(limited.reason).toBe('locked');
  });

  it('starts a fresh SMS challenge automatically when /user/2fa/verify says the provisional token expired', async () => {
    knobs.expiredChallenge = true;
    const fresh = await refusalOf(provisionPicnic(makeInput({ code: '654321', challenge: 'stale-token' })));
    expect(fresh.code).toBe('second_factor_needed');
    expect(fresh.challenge).toBe(knobs.provisionalToken);
    expect(fresh.message).toContain('new');
    expect(knobs.smsRequested).toBe(1);
  });
});
