/**
 * Signing an online account in, as the apps decide it (Home API 2.41): only the owner at 2.41 on the home network, for
 * a provider the Home box offers, is shown a Sign in button; consent that ended or the box-wide switch off say why not;
 * a start's code is taken only when it answers that start, for that account and provider, on a page the contract allows,
 * and never held past the contract's longest time; and the words carry the account and the provider.
 */

import type { OnlineAccountRow, OnlineOutput, OnlineSignInOutput } from '@whombat/home-api/v2';
import { ONLINE_SIGN_IN_EXAMPLES, ONLINE_WITH_SIGN_IN } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeOnlineWords } from './onlineAccounts';
import {
  homeOnlineSignInCode,
  homeOnlineSignInLeft,
  homeOnlineSignInNotice,
  homeOnlineSignInOffer,
  homeOnlineSignInPlace,
  homeOnlineSignInReadsAgain,
  homeOnlineSignInSaidText,
  homeOnlineSignInSpelled,
  homeOnlineSignInStatusLine,
  homeOnlineSignInWords,
} from './onlineSignIn';

type Page = Extract<OnlineOutput, { status: 'accounts' }>;
const PAGE = ONLINE_WITH_SIGN_IN as unknown as Page;
const ROW = PAGE.accounts[0] as OnlineAccountRow;
const NOW = Date.parse('2026-12-17T20:15:00+01:00');
const V41 = { major: 2, minor: 41 };
const OWNER = { version: V41, role: 'owner', route: 'home_network' } as const;
const W = homeOnlineSignInWords('en');
const NW = homeOnlineSignInWords('nl');
const START = ONLINE_SIGN_IN_EXAMPLES.start;
const STARTED = START.output as unknown as OnlineSignInOutput;
const EXPECT = { account: START.input.account, provider: 'home_connect' } as const;
const notOffered = (page: Page): Page => ({
  ...page,
  providers: page.providers.map((p) => ({ ...p, signIn: 'not_offered' as const })),
});

describe('where signing in stands', () => {
  it('is offered only where `online` says `device`, at 2.41', () => {
    expect(homeOnlineSignInPlace(PAGE, OWNER)).toBe('offered');
    expect(homeOnlineSignInPlace(PAGE, { ...OWNER, version: { major: 2, minor: 40 } })).toBe('older');
    expect(homeOnlineSignInPlace(notOffered(PAGE), { ...OWNER, route: 'own_link' })).toBe('away');
    expect(homeOnlineSignInPlace(notOffered(PAGE), OWNER)).toBe('missing');
  });

  it('the page says so, with 2.35’s words below 2.41 and none where it is offered', () => {
    expect(homeOnlineSignInNotice('offered')).toBeNull();
    expect(homeOnlineSignInNotice('older')?.title).toBe(homeOnlineWords('en').signIn.title);
    expect(homeOnlineSignInNotice('away')).toEqual(W.notice.away);
    expect(homeOnlineSignInNotice('missing', { locale: 'nl' })).toEqual(NW.notice.missing);
  });

  it('an account waiting for a sign-in says how it gets one', () => {
    expect(homeOnlineSignInStatusLine('needs_sign_in', 'offered')).toBe(W.statusLine.offered);
    expect(homeOnlineSignInStatusLine('needs_sign_in', 'away')).toBe(W.statusLine.away);
    expect(homeOnlineSignInStatusLine('needs_sign_in', 'older')).toBeNull();
    expect(homeOnlineSignInStatusLine('active', 'offered')).toBeNull();
  });
});

describe('an account’s Sign in button', () => {
  it('is the owner’s, at home, for an offered provider, asking exactly the account’s read scopes', () => {
    expect(homeOnlineSignInOffer(PAGE, ROW, OWNER, NOW)).toEqual({
      offer: 'shown',
      again: false,
      label: W.act.signIn,
      provider: 'home_connect',
      scopes: ['identify', 'monitor'],
    });
    expect(
      homeOnlineSignInOffer(PAGE, { ...ROW, signedIn: '2026-12-01T10:00:00Z' }, OWNER, NOW),
    ).toMatchObject({
      offer: 'shown',
      again: true,
      label: W.act.signInAgain,
    });
  });

  it.each([
    ['an admin', { ...OWNER, role: 'admin' as const }],
    ['through the box’s own Link', { ...OWNER, route: 'own_link' as const }],
    ['through a Whombat', { ...OWNER, route: 'whombat' as const }],
    ['below 2.41', { ...OWNER, version: { major: 2, minor: 40 } }],
    ['without a session', { ...OWNER, route: null }],
  ])('is never shown to %s', (_, asker) => {
    expect(homeOnlineSignInOffer(PAGE, ROW, asker, NOW)).toEqual({ offer: 'none' });
  });

  it('is never shown where it isn’t offered or for a revoked account', () => {
    expect(homeOnlineSignInOffer(notOffered(PAGE), ROW, OWNER, NOW)).toEqual({ offer: 'none' });
    const revoked = {
      ...ROW,
      status: 'revoked',
      on: false,
      revoked: { at: '2026-12-01T10:00:00Z', by: 'owner' },
    };
    expect(homeOnlineSignInOffer(PAGE, revoked as OnlineAccountRow, OWNER, NOW)).toEqual({ offer: 'none' });
  });

  it('says why not when consent ended by the clock or the box-wide switch is off', () => {
    const ended = { ...ROW, consentUntil: new Date(NOW - 1000).toISOString() };
    expect(homeOnlineSignInOffer(PAGE, ended, OWNER, NOW)).toEqual({
      offer: 'blocked',
      why: 'expired',
      text: W.blocked.expired,
    });
    expect(homeOnlineSignInOffer({ ...PAGE, on: false }, ROW, OWNER, NOW)).toMatchObject({
      offer: 'blocked',
      why: 'off',
    });
  });
});

describe('a start’s code', () => {
  const input = { ...START.input, scopes: [...START.input.scopes] };

  it('is taken when it answers the start sent, for that account and provider, on an allowed page', () => {
    const code = homeOnlineSignInCode(input, STARTED, EXPECT, NOW);
    expect(code).toMatchObject({
      handle: START.output.handle,
      userCode: START.output.userCode,
      verification: START.output.verification,
      expires: Date.parse(START.output.expires),
      checkAfter: Date.parse(START.output.checkAfter),
    });
  });

  it('is dropped for another account, other scopes, another provider or a page the contract doesn’t allow', () => {
    const other = 'oa_0000000000000fff';
    expect(homeOnlineSignInCode({ ...input, account: other }, STARTED, EXPECT, NOW)).toBeNull();
    expect(homeOnlineSignInCode({ ...input, scopes: ['monitor'] }, STARTED, EXPECT, NOW)).toBeNull();
    expect(homeOnlineSignInCode(input, STARTED, { ...EXPECT, account: other }, NOW)).toBeNull();
    const elsewhere = { ...STARTED, verification: 'https://login.example.com/device' } as OnlineSignInOutput;
    expect(homeOnlineSignInCode(input, elsewhere, EXPECT, NOW)).toBeNull();
    const withCode = {
      ...STARTED,
      verification: `${START.output.verification}?device_code=abc`,
    } as OnlineSignInOutput;
    expect(homeOnlineSignInCode(input, withCode, EXPECT, NOW)).toBeNull();
    expect(
      homeOnlineSignInCode(input, ONLINE_SIGN_IN_EXAMPLES.pending.output as OnlineSignInOutput, EXPECT, NOW),
    ).toBeNull();
  });

  it('is never held past the contract’s longest sign-in, and not at all once ended', () => {
    const far = { ...STARTED, expires: '2027-01-01T00:00:00Z' } as OnlineSignInOutput;
    expect(homeOnlineSignInCode(input, far, EXPECT, NOW)?.expires).toBe(NOW + 15 * 60_000);
    expect(homeOnlineSignInCode(input, STARTED, EXPECT, Date.parse(START.output.expires))).toBeNull();
  });

  it('is spelled out for a screen reader and counts down', () => {
    expect(homeOnlineSignInSpelled('KQ7D-M4TX')).toBe('The code is K Q 7 D, M 4 T X');
    expect(homeOnlineSignInSpelled('KQ7D-M4TX', { locale: 'nl' })).toBe('De code is K Q 7 D, M 4 T X');
    expect(homeOnlineSignInLeft(NOW + 272_400, NOW)).toBe('4:33');
    expect(homeOnlineSignInLeft(NOW - 5, NOW)).toBe('0:00');
  });
});

describe('what a sign-in says', () => {
  const kitchen = { label: 'Birch Row kitchen', provider: 'home_connect' } as const;

  it('names the account and the provider, and calls a problem a problem', () => {
    const done = homeOnlineSignInSaidText({ kind: 'signed_in' }, kitchen, NOW);
    expect(done).toEqual({ alert: false, text: expect.stringContaining(kitchen.label) });
    const denied = homeOnlineSignInSaidText({ kind: 'ended', why: 'denied' }, kitchen, NOW, { locale: 'nl' });
    expect(denied.alert).toBe(true);
    expect(denied.text).toContain('Home Connect');
    expect(denied.text).toContain(kitchen.label);
    expect(homeOnlineSignInSaidText({ kind: 'pending', wait: null }, kitchen, NOW).alert).toBe(false);
    expect(homeOnlineSignInSaidText({ kind: 'pending', wait: 'unreachable' }, kitchen, NOW).alert).toBe(true);
  });

  it('a rate limit says until when, while that is still ahead', () => {
    const at = new Date(NOW + 10 * 60_000).toISOString();
    const until = homeOnlineSignInSaidText(
      { kind: 'failed', failure: 'rate_limited', retryAt: at },
      kitchen,
      NOW,
      {
        timeZone: 'Europe/Amsterdam',
      },
    );
    expect(until.text).toContain('20:25');
    const later = homeOnlineSignInSaidText(
      { kind: 'failed', failure: 'rate_limited', retryAt: null },
      kitchen,
      NOW,
    );
    expect(later.text).toBe(W.failed.rateLimitedLater.replace('{provider}', 'Home Connect'));
  });

  it('reads the accounts again only after what changed them', () => {
    expect(homeOnlineSignInReadsAgain({ kind: 'signed_in' })).toBe(true);
    expect(homeOnlineSignInReadsAgain({ kind: 'refused', why: 'stale' })).toBe(true);
    expect(homeOnlineSignInReadsAgain({ kind: 'ended', why: 'account_changed' })).toBe(true);
    expect(homeOnlineSignInReadsAgain({ kind: 'refused', why: 'too_often' })).toBe(false);
    expect(homeOnlineSignInReadsAgain({ kind: 'pending', wait: null })).toBe(false);
    expect(homeOnlineSignInReadsAgain({ kind: 'lost', during: 'check' })).toBe(false);
  });
});
