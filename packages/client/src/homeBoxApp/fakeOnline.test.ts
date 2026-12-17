/**
 * The stand-in Home box's `online.signIn` and its stand-in provider keep to Home API 2.41
 * (`docs/contracts/home-online-services.md`): off unless configured; refusals in the contract's order; one handle, used
 * once, for the owner who started it; the provider asked only for a start or a check that is due; every answer in the
 * contract's shape; and no answer carrying the device code, nor a check's the user code or the page.
 */
import {
  HOME_ONLINE_SIGN_IN_MINOR,
  ONLINE_SIGN_IN_STARTS_PER_HOUR,
  type OnlineAccountRow,
  OnlineOutput,
  type OnlineSignInInput,
  OnlineSignInOutput,
} from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { createFakeOnlineHome, FAKE_ONLINE_SIGN_IN_SETTING } from './fakeOnlineHome';
import { FAKE_HOME_CONNECT_PAGE } from './fakeOnlineProvider';

const START = Date.parse('2026-12-17T19:15:00Z');
const days = (n: number) => new Date(START + n * 86_400_000).toISOString();

/* Birch Row, an invented home: the kitchen's account, waiting for a sign-in, and a revoked one. */
const KITCHEN: OnlineAccountRow = {
  account: 'oa_7d2c9e4b1a6f3058',
  provider: 'home_connect',
  label: 'Birch Row kitchen',
  status: 'needs_sign_in',
  on: true,
  requested: ['identify', 'monitor'],
  granted: [],
  unused: [],
  consentUntil: days(90),
  signedIn: null,
  revoked: null,
  failure: null,
  quota: { perDay: 300, perMinute: 6, usedToday: 0 },
  lastSuccess: null,
  appliances: [],
};
const REVOKED: OnlineAccountRow = {
  ...KITCHEN,
  account: 'oa_9f8e7d6c5b4a3021',
  label: 'Birch Row utility',
  status: 'revoked',
  on: false,
  revoked: { at: days(-2), by: 'owner' },
};
const ENDED: OnlineAccountRow = { ...KITCHEN, account: 'oa_0a1b2c3d4e5f6071', consentUntil: days(-1) };

function home(over: Partial<Parameters<typeof createFakeOnlineHome>[0]> = {}) {
  const clock = { t: START };
  let seed = 0;
  const box = createFakeOnlineHome({
    now: () => clock.t,
    rows: [KITCHEN, REVOKED, ENDED],
    random: (n) => Uint8Array.from({ length: n }, () => (seed = (seed * 31 + 7) % 251)),
    ...over,
  });
  const ask = async (input: OnlineSignInInput) => {
    const out = await box.api.call('online.signIn', input);
    // Every answer is one the contract allows.
    expect(OnlineSignInOutput.safeParse(out).success).toBe(true);
    return out;
  };
  const read = async () => {
    const out = OnlineOutput.parse(await box.api.call('online', {}));
    if (out.status !== 'accounts') throw new Error(`not accounts: ${out.status}`);
    return out;
  };
  const start = async (
    account = KITCHEN.account,
    scopes: ('identify' | 'monitor')[] = ['identify', 'monitor'],
  ) => ask({ action: 'start', revision: (await read()).revision, account, scopes });
  return { box, clock, ask, read, start };
}

describe('the stand-in Home box offers a sign-in only where the contract does', () => {
  it('is off unless its operator configured the provider, and then asks nothing', async () => {
    const { box, read, start } = home({ settings: [] });
    expect((await read()).providers[0]?.signIn).toBe('not_offered');
    expect(await start()).toMatchObject({ status: 'refused', why: 'not_offered' });
    expect(box.provider.asked().authorize).toBe(0);
  });

  it('says `device` only at 2.41 or later on the home network', async () => {
    const { box, read } = home();
    expect((await read()).providers[0]?.signIn).toBe('device');
    box.as({ route: 'own_link' });
    expect((await read()).providers[0]?.signIn).toBe('not_offered');
    box.as({ route: 'home_network', minor: HOME_ONLINE_SIGN_IN_MINOR - 1 });
    expect((await read()).providers[0]?.signIn).toBe('not_offered');
  });

  it('takes no setting but the provider’s allowed page', async () => {
    const { read } = home({
      settings: [{ provider: 'home_connect', verification: 'https://login.example.com/device' }],
    });
    expect((await read()).providers[0]?.signIn).toBe('not_offered');
  });
});

describe('a start is refused in the contract’s order, before the provider is asked', () => {
  it('route, then stale, unknown, revoked, ended consent and scopes', async () => {
    const { box, ask, read, start } = home();
    const { revision } = await read();
    box.as({ route: 'own_link' });
    expect(await start()).toEqual({ status: 'refused', why: 'route', revision: null });
    box.as({ route: 'home_network' });
    expect(
      await ask({
        action: 'start',
        revision: '0'.repeat(32),
        account: KITCHEN.account,
        scopes: ['identify', 'monitor'],
      }),
    ).toEqual({ status: 'refused', why: 'stale', revision });
    expect(await start('oa_0000000000000fff')).toMatchObject({ why: 'unknown_account', revision });
    expect(await start(REVOKED.account)).toMatchObject({ why: 'revoked' });
    expect(await start(ENDED.account)).toMatchObject({ why: 'expired' });
    expect(await start(KITCHEN.account, ['monitor'])).toMatchObject({ why: 'scope_mismatch' });
    expect(box.provider.asked().authorize).toBe(0);
  });

  it('the box-wide switch, the connection out, and too many starts in an hour', async () => {
    const { box, clock, start } = home();
    box.setOn(false);
    expect(await start()).toMatchObject({ why: 'off' });
    box.setOn(true);
    box.setEgress(false);
    expect(await start()).toMatchObject({ why: 'no_egress' });
    box.setEgress(true);
    for (let i = 0; i < ONLINE_SIGN_IN_STARTS_PER_HOUR; i++)
      expect(await start()).toMatchObject({ status: 'started' });
    expect(await start()).toMatchObject({ why: 'too_often' });
    expect(box.provider.asked().authorize).toBe(ONLINE_SIGN_IN_STARTS_PER_HOUR);
    clock.t += 3_600_000;
    expect(await start()).toMatchObject({ status: 'started' });
  });
});

describe('one sign-in, checked only when it is due', () => {
  it('shows the code and the configured page once, and signs in when the owner said yes', async () => {
    const { box, clock, ask, read, start } = home();
    const before = (await read()).revision;
    const started = await start();
    if (started.status !== 'started') throw new Error(started.status);
    expect(started.verification).toBe(FAKE_HOME_CONNECT_PAGE);
    expect(started.verification).toBe(FAKE_ONLINE_SIGN_IN_SETTING.verification);
    const check = { action: 'check', handle: started.handle } as const;
    // Too soon: answered without asking the provider.
    expect(await ask(check)).toMatchObject({ status: 'pending', failure: null });
    expect(box.provider.asked().token).toBe(0);
    clock.t = Date.parse(started.checkAfter);
    expect(await ask(check)).toMatchObject({ status: 'pending', failure: null });
    expect(box.provider.asked().token).toBe(1);
    expect(box.provider.approve(started.userCode)).toBe(true);
    clock.t += 5_000;
    const done = await ask(check);
    expect(done).toMatchObject({
      status: 'signed_in',
      account: { account: KITCHEN.account, status: 'active' },
    });
    if (done.status !== 'signed_in') throw new Error(done.status);
    expect(done.revision).not.toBe(before);
    expect(done.account.granted).toEqual(['identify', 'monitor']);
    expect((await read()).accounts[0]?.signedIn).not.toBeNull();
    // Used up.
    expect(await ask(check)).toEqual({ status: 'refused', why: 'unknown_handle', revision: null });
  });

  it('keeps the device code to itself, and only the start carries the code and the page', async () => {
    const { box, clock, ask, start } = home();
    const started = await start();
    if (started.status !== 'started') throw new Error(started.status);
    const outs: unknown[] = [started];
    clock.t = Date.parse(started.checkAfter);
    outs.push(await ask({ action: 'check', handle: started.handle }));
    box.provider.approve(started.userCode);
    clock.t += 5_000;
    outs.push(await ask({ action: 'check', handle: started.handle }));
    const text = JSON.stringify(outs);
    expect(text).not.toMatch(/device_code|verification_uri_complete/);
    expect(JSON.stringify(outs.slice(1))).not.toContain(started.userCode);
    expect(JSON.stringify(outs.slice(1))).not.toContain(started.verification);
  });

  it('a new start replaces the sign-in held, and another person never reaches it', async () => {
    const { box, ask, start } = home();
    const first = await start();
    const second = await start();
    if (first.status !== 'started' || second.status !== 'started') throw new Error('not started');
    expect(await ask({ action: 'check', handle: first.handle })).toMatchObject({ why: 'unknown_handle' });
    box.as({ person: 'hp_someone_else' });
    expect(await ask({ action: 'cancel', handle: second.handle })).toMatchObject({ why: 'unknown_handle' });
    box.as({ person: 'hp_owner' });
    expect(await ask({ action: 'cancel', handle: second.handle })).toEqual({
      status: 'cancelled',
      account: KITCHEN.account,
    });
    const asked = box.provider.asked().token;
    expect(await ask({ action: 'check', handle: second.handle })).toMatchObject({ why: 'unknown_handle' });
    expect(box.provider.asked().token).toBe(asked);
  });

  it('ends when the owner says no, when it runs out, and when the account or the switch changes', async () => {
    const denied = home();
    const a = await denied.start();
    if (a.status !== 'started') throw new Error(a.status);
    denied.box.provider.deny(a.userCode);
    denied.clock.t = Date.parse(a.checkAfter);
    expect(await denied.ask({ action: 'check', handle: a.handle })).toMatchObject({
      status: 'ended',
      why: 'denied',
    });

    const late = home();
    const b = await late.start();
    if (b.status !== 'started') throw new Error(b.status);
    late.clock.t = Date.parse(b.expires);
    expect(await late.ask({ action: 'check', handle: b.handle })).toMatchObject({
      status: 'ended',
      why: 'expired',
    });
    expect(late.box.provider.asked().token).toBe(0);

    const revoked = home();
    const c = await revoked.start();
    if (c.status !== 'started') throw new Error(c.status);
    revoked.box.revoke(KITCHEN.account);
    expect(await revoked.ask({ action: 'check', handle: c.handle })).toMatchObject({
      why: 'account_changed',
    });

    const off = home();
    const d = await off.start();
    if (d.status !== 'started') throw new Error(d.status);
    off.box.setOn(false);
    expect(await off.ask({ action: 'check', handle: d.handle })).toMatchObject({ why: 'not_offered' });

    const unsaved = home();
    const e = await unsaved.start();
    if (e.status !== 'started') throw new Error(e.status);
    unsaved.box.provider.approve(e.userCode);
    unsaved.box.setVault(false);
    unsaved.clock.t = Date.parse(e.checkAfter);
    expect(await unsaved.ask({ action: 'check', handle: e.handle })).toMatchObject({ why: 'not_saved' });
    expect(unsaved.box.rows()[0]?.signedIn).toBeNull();
  });
});

describe('the provider failing', () => {
  it.each([
    ['unreachable', { status: 'failed', failure: 'unreachable', retryAt: null }],
    ['timeout', { status: 'failed', failure: 'timeout' }],
    ['server_error', { status: 'failed', failure: 'provider_error' }],
    ['rejected', { status: 'failed', failure: 'rejected' }],
    ['other_page', { status: 'failed', failure: 'bad_response' }],
    ['no_device_code', { status: 'failed', failure: 'bad_response' }],
    ['device_is_user_code', { status: 'failed', failure: 'bad_response' }],
    ['short_expiry', { status: 'failed', failure: 'bad_response' }],
    ['long_interval', { status: 'failed', failure: 'bad_response' }],
    ['complete_page_only', { status: 'failed', failure: 'bad_response' }],
    ['not_json', { status: 'failed', failure: 'bad_response' }],
  ] as const)('a start meeting %s fails with nothing pending', async (fault, expected) => {
    const { box, ask, start } = home();
    box.provider.fail('authorize', fault);
    expect(await start()).toMatchObject(expected);
    expect(box.signIn.held()).toBeNull();
    expect(await ask({ action: 'check', handle: `osi_${'a'.repeat(32)}` })).toMatchObject({
      why: 'unknown_handle',
    });
  });

  it('a rate limit says until when', async () => {
    const { box, clock, start } = home();
    box.provider.fail('authorize', 'rate_limited');
    const out = await start();
    expect(out).toMatchObject({ status: 'failed', failure: 'rate_limited' });
    if (out.status !== 'failed') throw new Error(out.status);
    expect(Date.parse(out.retryAt ?? '')).toBe(clock.t + 60_000);
  });

  it('a check that gets no answer stays pending, waits as the provider says, and asks again only when checked', async () => {
    const { box, clock, ask, start } = home();
    const started = await start();
    if (started.status !== 'started') throw new Error(started.status);
    const check = { action: 'check', handle: started.handle } as const;
    clock.t = Date.parse(started.checkAfter);
    box.provider.fail('token', 'server_error');
    expect(await ask(check)).toMatchObject({ status: 'pending', failure: 'provider_error' });
    clock.t += 5_000;
    box.provider.fail('token', 'rate_limited');
    const limited = await ask(check);
    expect(limited).toMatchObject({ status: 'pending', failure: 'rate_limited' });
    if (limited.status !== 'pending') throw new Error(limited.status);
    expect(Date.parse(limited.checkAfter)).toBe(clock.t + 60_000);
    // Nothing more is asked of the provider until the owner checks again, after then.
    const asked = box.provider.asked().token;
    clock.t += 30_000;
    expect(await ask(check)).toMatchObject({ status: 'pending' });
    expect(box.provider.asked().token).toBe(asked);
  });
});
