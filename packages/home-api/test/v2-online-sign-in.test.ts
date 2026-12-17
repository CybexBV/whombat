import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  ONLINE_SIGN_IN_EXAMPLES,
  ONLINE_SIGN_IN_REFS,
  ONLINE_SIGN_IN_REFUSED,
  ONLINE_SIGN_IN_SETTING,
  ONLINE_WITH_SIGN_IN,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_ONLINE_SERVICES_MINOR,
  HOME_ONLINE_SIGN_IN_MINOR,
  homeAnswerOutput,
  ONLINE_SIGN_IN_CALL_NAMES,
  ONLINE_SIGN_IN_INTERVAL_MAX,
  ONLINE_SIGN_IN_REFUSALS,
  ONLINE_SIGN_IN_ROUTES,
  ONLINE_SIGN_IN_SECONDS_MAX,
  ONLINE_SIGN_IN_STARTS_PER_HOUR,
  type OnlineAccountRow,
  OnlineOutput,
  type OnlineSignInAccount,
  type OnlineSignInHandleInput,
  OnlineSignInInput,
  OnlineSignInOutput,
  type OnlineSignInPending,
  OnlineSignInSetting,
  type OnlineSignInStartInput,
  type OnlineTokenAnswer,
  onlineSignInAfterAsk,
  onlineSignInAnswers,
  onlineSignInForSupport,
  onlineSignInHandleCheck,
  onlineSignInOffer,
  onlineSignInSetting,
  onlineSignInShown,
  onlineSignInStartCheck,
  onlineSignInView,
  onlineVerificationAllowed,
  onlineWithoutSignIn,
  readCall,
} from '../src/v2/index.js';

const CALL = 'online.signIn';
const AT = HOME_ONLINE_SIGN_IN_MINOR;
const BEFORE = AT - 1;
const NOW = Date.parse('2026-12-17T20:16:00+01:00');
const PAGE = ONLINE_SIGN_IN_SETTING.verification;
const SETTINGS = [ONLINE_SIGN_IN_SETTING];
const IVO = 'ps_ivoaaaaaaaaaaaaaaaaaaa';
const MARA = 'ps_maraaaaaaaaaaaaaaaaaaa';
const inputs = Object.values(ONLINE_SIGN_IN_EXAMPLES).map((e) => e.input);
const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const START: OnlineSignInStartInput = {
  ...ONLINE_SIGN_IN_EXAMPLES.start.input,
  scopes: [...ONLINE_SIGN_IN_EXAMPLES.start.input.scopes],
};
const CHECK = ONLINE_SIGN_IN_EXAMPLES.pending.input;
const CANCEL = ONLINE_SIGN_IN_EXAMPLES.cancelled.input;
const KITCHEN: OnlineSignInAccount = {
  account: ONLINE_SIGN_IN_REFS.account,
  provider: 'home_connect',
  requested: ['identify', 'monitor'],
  revoked: false,
  consentUntil: Date.parse('2027-03-17T20:15:00+01:00'),
};
const BOX = {
  now: NOW,
  route: 'home_network',
  revision: ONLINE_SIGN_IN_REFS.revision,
  on: true,
  egress: true,
  settings: SETTINGS,
  account: KITCHEN,
  startsLastHour: 0,
} as const;
const PENDING: OnlineSignInPending = {
  handle: ONLINE_SIGN_IN_REFS.handle,
  person: IVO,
  account: KITCHEN.account,
  provider: 'home_connect',
  scopes: ['identify', 'monitor'],
  expires: NOW + 300_000,
  checkAfter: NOW + 5_000,
  intervalMs: 5_000,
  failure: null,
};
const HELD = { ...BOX, now: NOW + 5_000, person: IVO, pending: PENDING } as const;
/** The provider's documented device authorization answer, with invented values. */
const DEVICE_AUTHORIZATION = {
  device_code: 'invented-device-code-0123456789abcdef',
  user_code: ONLINE_SIGN_IN_REFS.userCode,
  verification_uri: PAGE,
  verification_uri_complete: `${PAGE}?user_code=invented-device-code-0123456789abcdef`,
  expires_in: 300,
  interval: 5,
} as const;

describe('Home API 2.40: signing an online account in', () => {
  it('is 2.40, after online accounts, and brings exactly one call', () => {
    expect(HOME_ONLINE_SIGN_IN_MINOR).toBe(40);
    expect(HOME_ONLINE_SIGN_IN_MINOR).toBeGreaterThan(HOME_ONLINE_SERVICES_MINOR);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(AT);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === AT)).toEqual([...ONLINE_SIGN_IN_CALL_NAMES]);
    expect(CALL_EXAMPLES[CALL]).toBe(ONLINE_SIGN_IN_EXAMPLES.start);
  });

  it('is unknown to an older app or an older Home box, and to a Whombat', () => {
    for (const input of inputs) {
      expect(readCall('home_box', CALL, input, BEFORE, AT)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: CALL },
      });
      expect(readCall('home_box', CALL, input, AT, BEFORE).ok).toBe(false);
      expect(readCall('whombat', CALL, input, AT, AT).ok).toBe(false);
      expect(readCall('home_box', CALL, input, AT, AT).ok).toBe(true);
    }
  });

  it('is the owner’s alone, never an admin’s, a shared screen’s, an assistant’s or support’s', () => {
    const spec = HOME_CALLS[CALL];
    expect(spec).toMatchObject({ answeredBy: 'home_box', need: 'owner', screens: false, agents: false });
    expect(spec.changes).toBe('home_records');
    expect('needFor' in spec).toBe(false);
    for (const input of inputs) {
      expect(askerRefusal(CALL, person('owner'), input)).toBeNull();
      for (const role of ['admin', 'member'] as const)
        expect(askerRefusal(CALL, person(role), input)).toEqual({ code: 'not_allowed', need: 'owner' });
      expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] }, input)).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
      expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents'] }, input)).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
    }
    expect(onlineSignInForSupport()).toBe(false);
  });

  it('comes only on the home network: never through a relay or the box’s own Link', () => {
    expect(ONLINE_SIGN_IN_ROUTES).toEqual(['home_network']);
    for (const route of ['whombat', 'own_link'] as const) {
      expect(onlineSignInStartCheck(START, { ...BOX, route })).toEqual({ do: 'refuse', why: 'route' });
      expect(onlineSignInHandleCheck(CHECK, { ...HELD, route })).toEqual({ do: 'refuse', why: 'route' });
      expect(onlineSignInHandleCheck(CANCEL, { ...HELD, route })).toEqual({ do: 'refuse', why: 'route' });
      expect(onlineSignInOffer('home_connect', SETTINGS, { minor: AT, route })).toBe('not_offered');
      expect(onlineSignInView(AT, { role: 'owner', route }, 'device')).toBe('unavailable');
    }
    expect(onlineSignInView(AT, { role: 'owner', route: 'home_network' }, 'device')).toBe('shown');
    expect(onlineSignInView(AT, { role: 'owner', route: 'home_network' }, 'not_offered')).toBe('unavailable');
    expect(onlineSignInView(AT, { role: 'admin', route: 'home_network' }, 'device')).toBe('unavailable');
    expect(onlineSignInView(BEFORE, { role: 'owner', route: 'home_network' }, 'device')).toBe('older');
    expect(onlineSignInView(Number.NaN, { role: 'owner', route: 'home_network' }, 'device')).toBe('older');
  });

  it('parses every example, and each answer is one its input may get', () => {
    for (const [name, { input, output }] of Object.entries(ONLINE_SIGN_IN_EXAMPLES)) {
      const asked = OnlineSignInInput.parse(input);
      const answered = OnlineSignInOutput.parse(output);
      expect(answered, name).toEqual(output);
      expect(onlineSignInAnswers(asked, answered), name).toBe(true);
    }
    const started = OnlineSignInOutput.parse(ONLINE_SIGN_IN_EXAMPLES.start.output);
    const pending = OnlineSignInOutput.parse(ONLINE_SIGN_IN_EXAMPLES.pending.output);
    expect(onlineSignInAnswers(CHECK, started)).toBe(false);
    expect(onlineSignInAnswers({ ...START, scopes: ['monitor'] }, started)).toBe(false);
    expect(onlineSignInAnswers(START, pending)).toBe(false);
    expect(onlineSignInAnswers({ ...CHECK, handle: ONLINE_SIGN_IN_REFS.replaced }, pending)).toBe(false);
    expect(
      onlineSignInAnswers(CANCEL, OnlineSignInOutput.parse(ONLINE_SIGN_IN_EXAMPLES.signedIn.output)),
    ).toBe(false);
    expect(onlineSignInAnswers(START, { status: 'refused', why: 'unknown_handle', revision: null })).toBe(
      false,
    );
    expect(onlineSignInAnswers(CHECK, OnlineSignInOutput.parse(ONLINE_SIGN_IN_EXAMPLES.stale.output))).toBe(
      false,
    );
  });

  it('refuses every input outside the contract before anything reads it', () => {
    for (const { input, why } of ONLINE_SIGN_IN_REFUSED) {
      const read = readCall('home_box', CALL, input, AT, AT);
      expect(read.ok, why).toBe(false);
      if (!read.ok) expect(read.error.code, why).toBe('invalid_input');
    }
  });

  it('carries no device code, token or client id, and the code and page only in a start’s answer', () => {
    const SECRET_KEYS =
      /device_?code|access_?token|refresh_?token|id_?token|client_?(id|secret)|verification_?uri/i;
    for (const [name, { output }] of Object.entries(ONLINE_SIGN_IN_EXAMPLES)) {
      const text = JSON.stringify(output);
      expect(text, name).not.toMatch(SECRET_KEYS);
      expect(text.includes(ONLINE_SIGN_IN_REFS.userCode), name).toBe(name === 'start');
      expect(text.includes(PAGE), name).toBe(name === 'start');
    }
    const started = ONLINE_SIGN_IN_EXAMPLES.start.output;
    for (const extra of [
      { deviceCode: 'invented' },
      { accessToken: 'invented' },
      { refreshToken: 'invented' },
      { clientId: 'invented' },
      { verificationComplete: `${PAGE}?user_code=invented` },
    ]) {
      expect(OnlineSignInOutput.safeParse({ ...started, ...extra }).success, Object.keys(extra)[0]).toBe(
        false,
      );
    }
    const pending = ONLINE_SIGN_IN_EXAMPLES.pending.output;
    for (const extra of [{ userCode: ONLINE_SIGN_IN_REFS.userCode }, { verification: PAGE }])
      expect(OnlineSignInOutput.safeParse({ ...pending, ...extra }).success).toBe(false);
  });

  it('shows only a short code and an allowed HTTPS page of the provider', () => {
    const started = ONLINE_SIGN_IN_EXAMPLES.start.output;
    for (const page of [
      'http://api.home-connect.com/security/oauth/device_verify',
      'https://api.home-connect.com:8443/security/oauth/device_verify',
      'https://user@api.home-connect.com/security/oauth/device_verify',
      'https://api.home-connect.com@example.com/security/oauth/device_verify',
      'https://api.home-connect.com.example.com/security/oauth/device_verify',
      'https://API.home-connect.com/security/oauth/device_verify',
      'https://simulator.home-connect.com/security/oauth/device_verify',
      'https://example.com/security/oauth/device_verify',
      'https://api.home-connect.com/security/oauth/device_verify?user_code=KQ7D-M4TX',
      'https://api.home-connect.com/security/oauth/device_verify#code',
      'https://api.home-connect.com/security/oauth/../../login',
      'https://api.home-connect.com/security/oauth/device/verify',
      'https://api.home-connect.com/security/oauth/',
      'https://api.home-connect.com/elsewhere/device_verify',
      'https://api.home-connect.com/security/oauth/device_verify ',
      `https://api.home-connect.com/security/oauth/${'a'.repeat(65)}`,
      'javascript:alert(1)',
    ]) {
      expect(onlineVerificationAllowed('home_connect', page), page).toBe(false);
      expect(OnlineSignInOutput.safeParse({ ...started, verification: page }).success, page).toBe(false);
    }
    expect(onlineVerificationAllowed('home_connect', PAGE)).toBe(true);
    expect(onlineVerificationAllowed('hasOwnProperty', PAGE)).toBe(false);
    expect(onlineVerificationAllowed('home_connect', 42)).toBe(false);
    for (const userCode of [
      'KQ7',
      'KQ7D M4TX',
      'KQ7D--M4TX',
      '-KQ7D',
      'KQ7D-M4TX-ABCD-EF',
      'KQ7D_M4TX',
      'ÄQ7D',
    ])
      expect(OnlineSignInOutput.safeParse({ ...started, userCode }).success, userCode).toBe(false);
    for (const userCode of ['KQ7D', 'kq7d-m4tx', '12345678', 'ABCD-EFGH-JKLM'])
      expect(OnlineSignInOutput.safeParse({ ...started, userCode }).success, userCode).toBe(true);
    expect(
      OnlineSignInOutput.safeParse({ ...started, checkAfter: '2026-12-17T20:21:01+01:00' }).success,
    ).toBe(false);
    expect(OnlineSignInOutput.safeParse({ ...started, scopes: ['identify', 'control'] }).success).toBe(false);
  });

  it('says why nothing was asked, with the revision only when the accounts were read', () => {
    for (const why of ONLINE_SIGN_IN_REFUSALS) {
      const without = ['route', 'unreadable', 'unknown_handle'].includes(why);
      const revision = ONLINE_SIGN_IN_REFS.revision;
      expect(OnlineSignInOutput.safeParse({ status: 'refused', why, revision: null }).success, why).toBe(
        without,
      );
      expect(OnlineSignInOutput.safeParse({ status: 'refused', why, revision }).success, why).toBe(!without);
    }
    const failed = ONLINE_SIGN_IN_EXAMPLES.rateLimited.output;
    expect(OnlineSignInOutput.safeParse({ ...failed, failure: 'timeout' }).success).toBe(false);
    expect(OnlineSignInOutput.safeParse({ ...failed, failure: 'timeout', retryAt: null }).success).toBe(true);
    const signedIn = ONLINE_SIGN_IN_EXAMPLES.signedIn.output;
    expect(
      OnlineSignInOutput.safeParse({ ...signedIn, account: { ...signedIn.account, signedIn: null } }).success,
    ).toBe(false);
  });
});

describe('Home API 2.40: off unless the operator configured it', () => {
  it('offers no provider’s sign-in by default', () => {
    for (const configured of [
      undefined,
      null,
      [],
      [{ provider: 'home_connect' }],
      [{ ...ONLINE_SIGN_IN_SETTING, extra: 1 }],
    ])
      expect(
        onlineSignInSetting('home_connect', configured as readonly unknown[] | null | undefined),
      ).toBeNull();
    expect(onlineSignInOffer('home_connect', undefined, { minor: AT, route: 'home_network' })).toBe(
      'not_offered',
    );
    expect(onlineSignInStartCheck(START, { ...BOX, settings: undefined })).toEqual({
      do: 'refuse',
      why: 'not_offered',
    });
  });

  it('takes only an exactly allowed page, and no two that disagree', () => {
    expect(onlineSignInSetting('home_connect', SETTINGS)).toEqual(ONLINE_SIGN_IN_SETTING);
    expect(onlineSignInSetting('home_connect', [ONLINE_SIGN_IN_SETTING, ONLINE_SIGN_IN_SETTING])).toEqual(
      ONLINE_SIGN_IN_SETTING,
    );
    const other = {
      provider: 'home_connect',
      verification: 'https://api.home-connect.com/security/oauth/other',
    };
    expect(OnlineSignInSetting.safeParse(other).success).toBe(true);
    expect(onlineSignInSetting('home_connect', [ONLINE_SIGN_IN_SETTING, other])).toBeNull();
    const elsewhere = {
      provider: 'home_connect',
      verification: 'https://example.com/security/oauth/device_verify',
    };
    expect(OnlineSignInSetting.safeParse(elsewhere).success).toBe(false);
    expect(onlineSignInSetting('home_connect', [elsewhere])).toBeNull();
    expect(OnlineSignInSetting.safeParse({ ...ONLINE_SIGN_IN_SETTING, clientId: 'invented' }).success).toBe(
      false,
    );
  });

  it('says `device` only at 2.40, on the home network, with the setting', () => {
    expect(onlineSignInOffer('home_connect', SETTINGS, { minor: AT, route: 'home_network' })).toBe('device');
    expect(onlineSignInOffer('home_connect', SETTINGS, { minor: BEFORE, route: 'home_network' })).toBe(
      'not_offered',
    );
    expect(onlineSignInOffer('home_connect', SETTINGS, { minor: Number.NaN, route: 'home_network' })).toBe(
      'not_offered',
    );
    expect(OnlineOutput.parse(ONLINE_WITH_SIGN_IN)).toEqual(ONLINE_WITH_SIGN_IN);
  });

  it('keeps `not_offered` for an app below 2.40, and changes no older call’s answer', () => {
    const withSignIn = homeAnswerOutput('online', ONLINE_WITH_SIGN_IN);
    const older = answerForMinor('online', withSignIn, BEFORE);
    expect(older.status === 'accounts' && older.providers.map((p) => p.signIn)).toEqual(['not_offered']);
    expect(OnlineOutput.parse(older)).toEqual(older);
    expect(answerForMinor('online', withSignIn, AT)).toEqual(withSignIn);
    expect(answerForMinor('online', withSignIn, HOME_ONLINE_SERVICES_MINOR)).toEqual(older);
    const none = homeAnswerOutput('online', CALL_EXAMPLES.online.output);
    expect(onlineWithoutSignIn(none)).toBe(none);
    expect(onlineWithoutSignIn({ status: 'unreadable' })).toEqual({ status: 'unreadable' });
    for (const name of HOME_CALL_NAMES) {
      if (HOME_CALLS[name].since >= AT) continue;
      const output = homeAnswerOutput(name, CALL_EXAMPLES[name].output);
      expect(answerForMinor(name, output, AT), name).toEqual(answerForMinor(name, output, BEFORE));
    }
  });
});

describe('Home API 2.40: what a start is checked against, in order', () => {
  const refuse = (why: string) => ({ do: 'refuse', why });

  it('starts for exactly the account’s read scopes, with the operator’s setting', () => {
    expect(onlineSignInStartCheck(START, BOX)).toEqual({
      do: 'start',
      setting: ONLINE_SIGN_IN_SETTING,
      scopes: ['identify', 'monitor'],
    });
    expect(onlineSignInStartCheck({ ...START, scopes: ['monitor', 'identify'] }, BOX).do).toBe('start');
    // An account switched off may be signed in, ready for when the owner switches it on.
    expect(onlineSignInStartCheck(START, { ...BOX, account: { ...KITCHEN } }).do).toBe('start');
  });

  it('refuses for the first reason that holds', () => {
    const cases: [Parameters<typeof onlineSignInStartCheck>[1], string][] = [
      [{ ...BOX, route: 'own_link', revision: null }, 'route'],
      [{ ...BOX, revision: null, account: null }, 'unreadable'],
      [{ ...BOX, revision: ONLINE_SIGN_IN_REFS.signedIn, account: null }, 'stale'],
      [{ ...BOX, account: null, on: false }, 'unknown_account'],
      [{ ...BOX, account: { ...KITCHEN, account: 'oa_0000000000000000' } }, 'unknown_account'],
      [{ ...BOX, account: { ...KITCHEN, revoked: true, consentUntil: NOW - 1 } }, 'revoked'],
      [{ ...BOX, account: { ...KITCHEN, consentUntil: NOW }, settings: [] }, 'expired'],
      [{ ...BOX, now: Number.NaN }, 'expired'],
      [{ ...BOX, account: { ...KITCHEN, requested: ['monitor'] }, settings: [] }, 'scope_mismatch'],
      [{ ...BOX, account: { ...KITCHEN, requested: ['identify', 'monitor', 'control'] } }, 'scope_mismatch'],
      [{ ...BOX, settings: [], on: false }, 'not_offered'],
      [{ ...BOX, on: false, egress: false }, 'off'],
      [{ ...BOX, egress: false, startsLastHour: ONLINE_SIGN_IN_STARTS_PER_HOUR }, 'no_egress'],
      [{ ...BOX, startsLastHour: ONLINE_SIGN_IN_STARTS_PER_HOUR }, 'too_often'],
      [{ ...BOX, startsLastHour: Number.NaN }, 'too_often'],
    ];
    for (const [box, why] of cases) expect(onlineSignInStartCheck(START, box), why).toEqual(refuse(why));
    expect(
      onlineSignInStartCheck(START, { ...BOX, startsLastHour: ONLINE_SIGN_IN_STARTS_PER_HOUR - 1 }).do,
    ).toBe('start');
  });
});

describe('Home API 2.40: one handle, used once', () => {
  it('knows a handle only for the owner who started it', () => {
    expect(onlineSignInHandleCheck(CHECK, HELD)).toEqual({ do: 'ask' });
    for (const box of [
      { ...HELD, pending: null },
      { ...HELD, person: MARA },
      { ...HELD, pending: { ...PENDING, handle: ONLINE_SIGN_IN_REFS.replaced } },
    ]) {
      expect(onlineSignInHandleCheck(CHECK, box)).toEqual({ do: 'refuse', why: 'unknown_handle' });
      expect(onlineSignInHandleCheck(CANCEL, box)).toEqual({ do: 'refuse', why: 'unknown_handle' });
    }
  });

  it('cancels whatever state the sign-in is in', () => {
    for (const box of [
      HELD,
      { ...HELD, now: PENDING.expires + 1 },
      { ...HELD, account: null },
      { ...HELD, on: false },
    ])
      expect(onlineSignInHandleCheck(CANCEL, box)).toEqual({ do: 'cancel' });
  });

  it('ends a check when the account, the box or the time changed', () => {
    const cases: [Parameters<typeof onlineSignInHandleCheck>[1], string][] = [
      [{ ...HELD, account: null }, 'account_changed'],
      [{ ...HELD, account: { ...KITCHEN, revoked: true } }, 'account_changed'],
      [{ ...HELD, account: { ...KITCHEN, consentUntil: HELD.now } }, 'account_changed'],
      [{ ...HELD, account: { ...KITCHEN, requested: ['monitor'] } }, 'account_changed'],
      [{ ...HELD, account: { ...KITCHEN, account: 'oa_0000000000000000' } }, 'account_changed'],
      [{ ...HELD, on: false }, 'not_offered'],
      [{ ...HELD, egress: false }, 'not_offered'],
      [{ ...HELD, settings: [] }, 'not_offered'],
      [{ ...HELD, now: PENDING.expires }, 'expired'],
    ];
    for (const [box, why] of cases)
      expect(onlineSignInHandleCheck(CHECK, box), why).toEqual({ do: 'end', why });
  });

  it('never asks the provider before `checkAfter`', () => {
    expect(onlineSignInHandleCheck(CHECK, { ...HELD, now: PENDING.checkAfter - 1 })).toEqual({ do: 'wait' });
    expect(onlineSignInHandleCheck(CHECK, { ...HELD, now: PENDING.checkAfter })).toEqual({ do: 'ask' });
  });
});

describe('Home API 2.40: the provider’s answers, in Home’s words', () => {
  const at = NOW + 10_000;
  const after = (answer: OnlineTokenAnswer, pending = PENDING) => onlineSignInAfterAsk(answer, pending, at);

  it('signs in only when tokens came', () => {
    expect(after({ kind: 'tokens' })).toEqual({ next: 'signed_in' });
  });

  it('keeps waiting while the owner hasn’t finished, slower when asked to', () => {
    expect(after({ kind: 'error', error: 'authorization_pending' })).toEqual({
      next: 'pending',
      checkAfter: at + 5_000,
      intervalMs: 5_000,
      failure: null,
    });
    expect(after({ kind: 'error', error: 'slow_down' })).toEqual({
      next: 'pending',
      checkAfter: at + 10_000,
      intervalMs: 10_000,
      failure: null,
    });
    const slowest = { ...PENDING, intervalMs: ONLINE_SIGN_IN_INTERVAL_MAX * 1000 };
    const slowed = after({ kind: 'error', error: 'slow_down' }, slowest);
    expect(slowed.next === 'pending' && slowed.intervalMs).toBe(ONLINE_SIGN_IN_INTERVAL_MAX * 1000);
  });

  it('waits out a failure only until the next check, never past the end', () => {
    for (const kind of ['unreachable', 'timeout'] as const)
      expect(after({ kind })).toEqual({
        next: 'pending',
        checkAfter: at + 5_000,
        intervalMs: 5_000,
        failure: kind,
      });
    expect(after({ kind: 'http', status: 503, retryAfterSeconds: null })).toMatchObject({
      next: 'pending',
      failure: 'provider_error',
    });
    expect(after({ kind: 'http', status: 429, retryAfterSeconds: 30 })).toEqual({
      next: 'pending',
      checkAfter: at + 30_000,
      intervalMs: 5_000,
      failure: 'rate_limited',
    });
    for (const retryAfterSeconds of [null, Number.NaN, -5, 1])
      expect(after({ kind: 'http', status: 429, retryAfterSeconds })).toMatchObject({
        checkAfter: at + 5_000,
      });
    expect(after({ kind: 'http', status: 429, retryAfterSeconds: 86_400 })).toMatchObject({
      checkAfter: PENDING.expires,
    });
    const nearEnd = { ...PENDING, expires: at + 1_000 };
    expect(after({ kind: 'error', error: 'authorization_pending' }, nearEnd)).toMatchObject({
      checkAfter: nearEnd.expires,
    });
  });

  it('ends on a refusal, a no, a lapse or an answer it doesn’t document', () => {
    expect(after({ kind: 'error', error: 'access_denied' })).toEqual({ next: 'end', why: 'denied' });
    expect(after({ kind: 'error', error: 'expired_token' })).toEqual({ next: 'end', why: 'expired' });
    for (const error of [
      'invalid_request',
      'invalid_client',
      'invalid_grant',
      'unauthorized_client',
      'invalid_scope',
    ])
      expect(after({ kind: 'error', error }), error).toEqual({ next: 'end', why: 'rejected' });
    for (const error of ['server_error', 'hasOwnProperty', ''])
      expect(after({ kind: 'error', error }), error).toEqual({ next: 'end', why: 'bad_response' });
    expect(after({ kind: 'http', status: 401, retryAfterSeconds: null })).toEqual({
      next: 'end',
      why: 'rejected',
    });
    expect(after({ kind: 'http', status: 302, retryAfterSeconds: null })).toEqual({
      next: 'end',
      why: 'bad_response',
    });
    expect(after({ kind: 'bad_response' })).toEqual({ next: 'end', why: 'bad_response' });
  });
});

describe('Home API 2.40: what of the provider’s device authorization the owner sees', () => {
  it('the user code and the configured page, never the device code or the complete address', () => {
    const shown = onlineSignInShown(DEVICE_AUTHORIZATION, ONLINE_SIGN_IN_SETTING, NOW);
    expect(shown).toEqual({
      userCode: ONLINE_SIGN_IN_REFS.userCode,
      verification: PAGE,
      expires: NOW + 300_000,
      checkAfter: NOW + 5_000,
      intervalMs: 5_000,
    });
    expect(JSON.stringify(shown)).not.toContain(DEVICE_AUTHORIZATION.device_code);
    expect(JSON.stringify(shown)).not.toContain('?');
  });

  it('holds at most 15 minutes and asks every 5 seconds when the provider says nothing', () => {
    const long = onlineSignInShown(
      { ...DEVICE_AUTHORIZATION, expires_in: 86_400 },
      ONLINE_SIGN_IN_SETTING,
      NOW,
    );
    expect(long?.expires).toBe(NOW + ONLINE_SIGN_IN_SECONDS_MAX * 1000);
    const { interval: _interval, ...noInterval } = DEVICE_AUTHORIZATION;
    expect(onlineSignInShown(noInterval, ONLINE_SIGN_IN_SETTING, NOW)?.intervalMs).toBe(5_000);
  });

  it('shows nothing for an answer out of shape', () => {
    const bad: unknown[] = [
      null,
      [],
      'KQ7D-M4TX',
      { ...DEVICE_AUTHORIZATION, device_code: undefined },
      { ...DEVICE_AUTHORIZATION, device_code: 'short' },
      { ...DEVICE_AUTHORIZATION, device_code: 'with spaces in the device code' },
      { ...DEVICE_AUTHORIZATION, user_code: DEVICE_AUTHORIZATION.device_code },
      { ...DEVICE_AUTHORIZATION, device_code: 'KQ7D-M4TX-0000000', user_code: 'KQ7D-M4TX-0000000' },
      { ...DEVICE_AUTHORIZATION, user_code: 'KQ7D M4TX' },
      { ...DEVICE_AUTHORIZATION, verification_uri: 'https://example.com/device' },
      { ...DEVICE_AUTHORIZATION, verification_uri: `${PAGE}?user_code=KQ7D-M4TX` },
      { ...DEVICE_AUTHORIZATION, verification_uri: undefined },
      { ...DEVICE_AUTHORIZATION, expires_in: 59 },
      { ...DEVICE_AUTHORIZATION, expires_in: '300' },
      { ...DEVICE_AUTHORIZATION, interval: 0 },
      { ...DEVICE_AUTHORIZATION, interval: ONLINE_SIGN_IN_INTERVAL_MAX + 1 },
      { ...DEVICE_AUTHORIZATION, interval: 2.5 },
    ];
    for (const body of bad)
      expect(onlineSignInShown(body, ONLINE_SIGN_IN_SETTING, NOW), JSON.stringify(body)).toBeNull();
    expect(onlineSignInShown(DEVICE_AUTHORIZATION, ONLINE_SIGN_IN_SETTING, Number.NaN)).toBeNull();
  });
});

/**
 * A Home box's sign-in, as the contract says it runs, over a fake provider and a clock the test moves: what the owner
 * asks, what the provider is asked, and that nothing is asked by itself.
 */
function signInBox() {
  let now = NOW;
  let pending: OnlineSignInPending | null = null;
  let made = 0;
  let starts = 0;
  let revision: string = ONLINE_SIGN_IN_REFS.revision;
  let account: OnlineSignInAccount | null = KITCHEN;
  const asked: string[] = [];
  const answers: OnlineTokenAnswer[] = [];
  const iso = (ms: number) => new Date(ms).toISOString().replace('Z', '+00:00');
  const handle = () => `osi_${'abcdefghijklmnopqrstuvwxyz234567'.charAt(++made)}${'k'.repeat(31)}`;
  const row = (): OnlineAccountRow => ({
    ...(ONLINE_SIGN_IN_EXAMPLES.signedIn.output.account as unknown as OnlineAccountRow),
    signedIn: iso(now),
  });

  function ask(person: string, input: OnlineSignInStartInput | OnlineSignInHandleInput): OnlineSignInOutput {
    const out = answer(person, input);
    expect(onlineSignInAnswers(input, out)).toBe(true);
    return OnlineSignInOutput.parse(out);
  }

  function answer(
    person: string,
    input: OnlineSignInStartInput | OnlineSignInHandleInput,
  ): OnlineSignInOutput {
    const box = { now, route: 'home_network', on: true, egress: true, settings: SETTINGS } as const;
    if (input.action === 'start') {
      const check = onlineSignInStartCheck(input, { ...box, revision, account, startsLastHour: starts });
      if (check.do === 'refuse') return { status: 'refused', why: check.why, revision };
      starts += 1;
      asked.push('device_authorization');
      const shown = onlineSignInShown(DEVICE_AUTHORIZATION, check.setting, now);
      if (!shown) return { status: 'failed', account: input.account, failure: 'bad_response', retryAt: null };
      pending = {
        handle: handle(),
        person,
        account: input.account,
        provider: 'home_connect',
        scopes: check.scopes,
        expires: shown.expires,
        checkAfter: shown.checkAfter,
        intervalMs: shown.intervalMs,
        failure: null,
      };
      return {
        status: 'started',
        handle: pending.handle,
        account: input.account,
        provider: 'home_connect',
        scopes: [...check.scopes],
        userCode: shown.userCode,
        verification: shown.verification,
        expires: iso(shown.expires),
        checkAfter: iso(shown.checkAfter),
      };
    }
    const held: OnlineSignInPending | null = pending;
    const check = onlineSignInHandleCheck(input, { ...box, person, pending: held, account });
    if (check.do === 'refuse') return { status: 'refused', why: check.why, revision: null };
    if (held === null) throw new Error('a known handle has a sign-in');
    if (check.do === 'cancel') {
      pending = null;
      return { status: 'cancelled', account: held.account };
    }
    if (check.do === 'end') {
      pending = null;
      return { status: 'ended', account: held.account, why: check.why };
    }
    if (check.do === 'ask') {
      asked.push('token');
      const next = onlineSignInAfterAsk(answers.shift() ?? { kind: 'timeout' }, held, now);
      if (next.next === 'signed_in') {
        pending = null;
        revision = ONLINE_SIGN_IN_REFS.signedIn;
        return { status: 'signed_in', revision, account: row() };
      }
      if (next.next === 'end') {
        pending = null;
        return { status: 'ended', account: held.account, why: next.why };
      }
      pending = { ...held, checkAfter: next.checkAfter, intervalMs: next.intervalMs, failure: next.failure };
    }
    const still = pending ?? held;
    return {
      status: 'pending',
      handle: still.handle,
      account: still.account,
      expires: iso(still.expires),
      checkAfter: iso(still.checkAfter),
      failure: still.failure,
    };
  }

  return {
    ask,
    asked,
    answers,
    wait: (ms: number) => {
      now += ms;
    },
    forget: () => {
      account = null;
    },
    start: (scopes: OnlineSignInStartInput['scopes'] = ['identify', 'monitor']) =>
      ({ action: 'start', revision, account: KITCHEN.account, scopes }) as OnlineSignInStartInput,
  };
}

const handleOf = (out: OnlineSignInOutput) => {
  if (out.status !== 'started') throw new Error(`expected started, got ${out.status}`);
  return out.handle;
};

describe('Home API 2.40: a sign-in from start to end', () => {
  it('asks the provider once per check the owner makes, never sooner, and signs in once', () => {
    const box = signInBox();
    const handle = handleOf(box.ask(IVO, box.start()));
    expect(box.asked).toEqual(['device_authorization']);
    // Checked at once: not yet time to ask.
    expect(box.ask(IVO, { action: 'check', handle })).toMatchObject({ status: 'pending', failure: null });
    expect(box.asked).toEqual(['device_authorization']);
    box.wait(5_000);
    box.answers.push({ kind: 'error', error: 'slow_down' });
    expect(box.ask(IVO, { action: 'check', handle })).toMatchObject({ status: 'pending' });
    box.wait(5_000);
    expect(box.ask(IVO, { action: 'check', handle })).toMatchObject({ status: 'pending' });
    expect(box.asked).toEqual(['device_authorization', 'token']);
    // Nobody checks for a minute: nothing is asked by itself.
    box.wait(60_000);
    expect(box.asked).toHaveLength(2);
    box.answers.push({ kind: 'tokens' });
    const signedIn = box.ask(IVO, { action: 'check', handle });
    expect(signedIn).toMatchObject({ status: 'signed_in', revision: ONLINE_SIGN_IN_REFS.signedIn });
    expect(box.ask(IVO, { action: 'check', handle })).toEqual({
      status: 'refused',
      why: 'unknown_handle',
      revision: null,
    });
    expect(box.ask(IVO, { action: 'cancel', handle })).toMatchObject({ why: 'unknown_handle' });
    expect(box.asked).toHaveLength(3);
  });

  it('keeps one sign-in at a time: a new start replaces the one before', () => {
    const box = signInBox();
    const first = handleOf(box.ask(IVO, box.start()));
    const second = handleOf(box.ask(IVO, box.start()));
    expect(second).not.toBe(first);
    expect(box.ask(IVO, { action: 'check', handle: first })).toMatchObject({ why: 'unknown_handle' });
    expect(box.ask(IVO, { action: 'check', handle: second })).toMatchObject({ status: 'pending' });
  });

  it('is the starter’s alone, and cancelling uses it up', () => {
    const box = signInBox();
    const handle = handleOf(box.ask(IVO, box.start()));
    expect(box.ask(MARA, { action: 'check', handle })).toMatchObject({ why: 'unknown_handle' });
    expect(box.ask(MARA, { action: 'cancel', handle })).toMatchObject({ why: 'unknown_handle' });
    expect(box.ask(IVO, { action: 'cancel', handle })).toEqual({
      status: 'cancelled',
      account: KITCHEN.account,
    });
    expect(box.ask(IVO, { action: 'check', handle })).toMatchObject({ why: 'unknown_handle' });
    expect(box.asked).toEqual(['device_authorization']);
  });

  it('runs out when nobody finishes, and ends once', () => {
    const box = signInBox();
    const handle = handleOf(box.ask(IVO, box.start()));
    box.wait(300_000);
    expect(box.ask(IVO, { action: 'check', handle })).toEqual({
      status: 'ended',
      account: KITCHEN.account,
      why: 'expired',
    });
    expect(box.ask(IVO, { action: 'check', handle })).toMatchObject({ why: 'unknown_handle' });
    expect(box.asked).toEqual(['device_authorization']);
  });

  it('ends without asking when the account is forgotten meanwhile, or on the owner’s no', () => {
    const box = signInBox();
    const handle = handleOf(box.ask(IVO, box.start()));
    box.wait(5_000);
    box.answers.push({ kind: 'error', error: 'access_denied' });
    expect(box.ask(IVO, { action: 'check', handle })).toMatchObject({ status: 'ended', why: 'denied' });
    const again = handleOf(box.ask(IVO, box.start()));
    box.forget();
    box.wait(5_000);
    expect(box.ask(IVO, { action: 'check', handle: again })).toMatchObject({
      status: 'ended',
      why: 'account_changed',
    });
    expect(box.asked).toEqual(['device_authorization', 'token', 'device_authorization']);
  });

  it('starts at most so many times an hour, and never for other scopes than the account’s', () => {
    const box = signInBox();
    expect(box.ask(IVO, box.start(['monitor']))).toMatchObject({ status: 'refused', why: 'scope_mismatch' });
    for (let i = 0; i < ONLINE_SIGN_IN_STARTS_PER_HOUR; i++)
      expect(box.ask(IVO, box.start()).status).toBe('started');
    expect(box.ask(IVO, box.start())).toMatchObject({ status: 'refused', why: 'too_often' });
    expect(box.asked).toHaveLength(ONLINE_SIGN_IN_STARTS_PER_HOUR);
  });
});
