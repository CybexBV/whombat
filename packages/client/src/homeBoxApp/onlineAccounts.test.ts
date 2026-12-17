/**
 * The owner's online accounts in words (Home API 2.35): only the owner on the home network or the box's own Link sees
 * them; the clock decides whether consent and readings still stand; a revoked account is only forgotten; the owner's new
 * account has nothing chosen for them and never asks for more than reading; every change is the contract's own; and
 * sign-in is said to be missing, never implied. Juniper Court, the contract's invented home, and Pine Row, another.
 */
import {
  ONLINE_ACCOUNTS_MAX,
  ONLINE_SET_REFUSALS,
  type OnlineAccountRow,
  type OnlineOutput,
  OnlineSetInput,
} from '@whombat/home-api/v2';
import { MEDIA_CALL_EXAMPLES, MEDIA_REFS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import {
  HOME_ONLINE_EMPTY_DRAFT,
  homeOnlineAccess,
  homeOnlineAccountView,
  homeOnlineDraftChoice,
  homeOnlineErrorText,
  homeOnlineRefusalText,
  homeOnlineSetInput,
  homeOnlineStatusNow,
  homeOnlineView,
  homeOnlineWords,
} from './onlineAccounts';

const W = homeOnlineWords('en');
const NL = homeOnlineWords('nl');
const V35 = { major: 2, minor: 35 } as const;
const NOW = Date.parse('2026-12-17T20:20:00+01:00');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const ahead = (days: number) => new Date(NOW + days * 86_400_000).toISOString();

const PAGE = structuredClone(MEDIA_CALL_EXAMPLES.online.output) as unknown as Extract<
  OnlineOutput,
  { status: 'accounts' }
>;
const KITCHEN = PAGE.accounts[0] as OnlineAccountRow;

/** Pine Row's laundry account, reading two appliances. */
const laundry = (over: Partial<OnlineAccountRow> = {}): OnlineAccountRow => ({
  account: 'oa_7b1d3f5a9c2e4b60',
  provider: 'home_connect',
  label: 'Laundry room',
  status: 'active',
  on: true,
  requested: ['identify', 'monitor'],
  granted: ['identify', 'monitor'],
  unused: ['settings'],
  consentUntil: ahead(40),
  signedIn: ago(60 * 24 * 3),
  revoked: null,
  failure: null,
  quota: { perDay: 300, perMinute: 6, usedToday: 42 },
  lastSuccess: ago(4),
  appliances: [
    {
      appliance: 'oap_1a3c5e7b9d2f4a60',
      kind: 'washer',
      connected: true,
      operation: 'run',
      door: 'locked',
      remoteControl: true,
      remoteStart: true,
      localControl: false,
      unsupported: 3,
      observed: ago(5),
      fresh: true,
    },
    {
      appliance: 'oap_2b4d6f8a1c3e5b70',
      kind: 'dryer',
      connected: false,
      operation: null,
      door: null,
      remoteControl: null,
      remoteStart: null,
      localControl: null,
      unsupported: 0,
      observed: ago(90),
      fresh: false,
    },
  ],
  ...over,
});

describe('who sees online accounts, and where', () => {
  const home = { route: 'home_network', connected: true } as const;
  it('nothing below 2.35, anywhere', () => {
    expect(homeOnlineAccess({ major: 2, minor: 34 }, { role: 'owner', ...home })).toEqual({ view: 'older' });
    expect(homeOnlineAccess(null, { role: 'owner', ...home })).toEqual({ view: 'older' });
  });

  it('only the owner: an admin, a member or a role not known yet sees nothing', () => {
    for (const role of ['admin', 'member', null] as const)
      expect(homeOnlineAccess(V35, { role, ...home })).toEqual({ view: 'hidden' });
  });

  it('the owner on the home network or the box’s own Link; through a Whombat or offline it says why', () => {
    expect(homeOnlineAccess(V35, { role: 'owner', ...home })).toEqual({ view: 'shown' });
    expect(homeOnlineAccess(V35, { role: 'owner', route: 'own_link', connected: true })).toEqual({
      view: 'shown',
    });
    expect(homeOnlineAccess(V35, { role: 'owner', route: 'whombat', connected: true })).toEqual({
      view: 'away',
      why: 'route',
    });
    expect(homeOnlineAccess(V35, { role: 'owner', route: 'home_network', connected: false })).toEqual({
      view: 'away',
      why: 'offline',
    });
  });
});

describe('an account in words', () => {
  it('says the contract’s example isn’t signed in, and that this Home box can’t sign in', () => {
    const view = homeOnlineView(PAGE, NOW);
    expect(view.signInMissing).toBe(true);
    expect(view.revision).toBe(MEDIA_REFS.online);
    expect(view.boxOff).toBe(W.boxOff);
    const kitchen = view.accounts[0];
    expect(kitchen).toMatchObject({
      status: 'needs_sign_in',
      tone: 'warn',
      statusText: W.status.needs_sign_in,
      granted: W.grantedNone,
      unused: null,
      failure: null,
      lastRead: W.neverRead,
      readsLeft: 300,
    });
    expect(kitchen?.quota).toContain('300');
    expect(view.providers).toEqual([
      { provider: 'home_connect', name: 'Home Connect', scopes: ['identify', 'monitor'] },
    ]);
  });

  it('lets the clock end consent, whatever the answer said, but never hides a revocation or a switch-off', () => {
    expect(homeOnlineStatusNow({ status: 'active', consentUntil: ago(1) }, NOW)).toBe('expired');
    expect(homeOnlineStatusNow({ status: 'provider_down', consentUntil: ago(1) }, NOW)).toBe('expired');
    expect(homeOnlineStatusNow({ status: 'revoked', consentUntil: ago(1) }, NOW)).toBe('revoked');
    expect(homeOnlineStatusNow({ status: 'off', consentUntil: ago(1) }, NOW)).toBe('off');
    const view = homeOnlineAccountView(laundry({ consentUntil: ago(1) }), NOW);
    expect(view.status).toBe('expired');
    expect(view.consent).toContain(W.consent.ended.split(' {')[0] as string);
    // An account that doesn't read now has no current readings.
    expect(view.appliances.every((a) => !a.fresh)).toBe(true);
  });

  it('shows a reading as current only within the contract’s limit, and an appliance out of reach with no state', () => {
    const now = homeOnlineAccountView(laundry(), NOW);
    expect(now.tone).toBe('ok');
    expect(now.unused).toContain(W.scopes.settings);
    const [washer, dryer] = now.appliances;
    expect(washer).toMatchObject({ title: W.appliances.kinds.washer, fresh: true, connected: true });
    expect(washer?.state).toContain(W.appliances.operations.run);
    expect(washer?.notes).toContain(W.appliances.remote);
    expect(washer?.notes.join(' ')).toContain('3');
    expect(dryer).toMatchObject({
      connected: false,
      state: W.appliances.outOfReach,
      when: null,
      fresh: false,
    });

    const old = laundry();
    (old.appliances[0] as { observed: string }).observed = ago(31);
    const later = homeOnlineAccountView(old, NOW).appliances[0];
    expect(later?.fresh).toBe(false);
    expect(later?.when).toContain(W.appliances.stale.split(' {')[0] as string);
  });

  it('says a failure with how often, and when the next read may be or that it waits for the owner', () => {
    const backingOff = homeOnlineAccountView(
      laundry({
        status: 'provider_down',
        failure: {
          code: 'timeout',
          since: ago(20),
          count: 3,
          retryAt: new Date(NOW + 600_000).toISOString(),
        },
      }),
      NOW,
    );
    expect(backingOff.failure).toContain(W.failure.why.timeout);
    expect(backingOff.failure).toContain('3');
    expect(backingOff.failure).toContain(W.failure.retry.split(' {')[0] as string);
    const waits = homeOnlineAccountView(
      laundry({
        status: 'scope_missing',
        failure: { code: 'scope_missing', since: ago(5), count: 1, retryAt: null },
      }),
      NOW,
    );
    expect(waits.failure).toContain(W.failure.waits);
    const passed = homeOnlineAccountView(
      laundry({ failure: { code: 'unreachable', since: ago(30), count: 2, retryAt: ago(10) } }),
      NOW,
    );
    expect(passed.failure).not.toContain(W.failure.retry.split(' {')[0] as string);
    expect(passed.failure).not.toContain(W.failure.waits);
  });

  it('offers only forgetting for a revoked account, and only the switch it isn’t at for one in use', () => {
    const revoked = homeOnlineAccountView(
      laundry({ status: 'revoked', on: false, revoked: { at: ago(3), by: 'provider' } }),
      NOW,
    );
    expect(revoked.may).toEqual({ on: false, off: false, renew: false, revoke: false, forget: true });
    expect(revoked.tone).toBe('off');
    expect(homeOnlineAccountView(laundry(), NOW).may).toEqual({
      on: false,
      off: true,
      renew: true,
      revoke: true,
      forget: false,
    });
    expect(homeOnlineAccountView(laundry({ on: false, status: 'off' }), NOW).may.on).toBe(true);
  });

  it('says when no more accounts can be added', () => {
    const full = {
      ...PAGE,
      accounts: Array.from({ length: ONLINE_ACCOUNTS_MAX }, (_, i) => ({
        ...KITCHEN,
        account: `oa_${String(i).padStart(16, '0')}`,
      })),
    };
    expect(homeOnlineView(full, NOW).full).toContain(String(ONLINE_ACCOUNTS_MAX));
    expect(homeOnlineView(PAGE, NOW).full).toBeNull();
    expect(homeOnlineView({ ...PAGE, accounts: [] }, NOW).none).toBe(W.none);
  });
});

describe('a new account, chosen by the owner', () => {
  const providers = homeOnlineView(PAGE, NOW).providers;

  it('chooses nothing for the owner but the only provider there is', () => {
    const empty = homeOnlineDraftChoice(HOME_ONLINE_EMPTY_DRAFT, providers);
    expect(empty).toEqual({ ok: false, missing: ['label', 'scopes', 'days', 'budget'] });
    const two = [...providers, { ...providers[0], provider: 'other' } as never];
    expect(homeOnlineDraftChoice(HOME_ONLINE_EMPTY_DRAFT, two)).toMatchObject({
      missing: expect.arrayContaining(['provider']),
    });
  });

  it('never sends a scope that changes an appliance', () => {
    const asked = homeOnlineDraftChoice(
      { provider: 'home_connect', label: 'Kitchen', scopes: ['monitor', 'control'], days: 90, budget: 'low' },
      providers,
    );
    expect(asked).toEqual({ ok: false, missing: ['scopes'] });
  });

  it('sends exactly what was chosen, at the revision seen, as the contract takes it', () => {
    const chosen = homeOnlineDraftChoice(
      { provider: null, label: '  Kitchen  ', scopes: ['monitor', 'identify'], days: 30, budget: 'low' },
      providers,
    );
    if (!chosen.ok) throw new Error('not chosen');
    const input = homeOnlineSetInput({ kind: 'create', create: chosen.create }, MEDIA_REFS.online);
    expect(input).toEqual({
      action: 'create',
      revision: MEDIA_REFS.online,
      provider: 'home_connect',
      label: 'Kitchen',
      scopes: ['identify', 'monitor'],
      consentDays: 30,
      perDay: 100,
      perMinute: 2,
    });
    expect(OnlineSetInput.safeParse(input).success).toBe(true);
  });
});

describe('the owner’s changes', () => {
  const rev = MEDIA_REFS.online;
  const kitchen = { account: MEDIA_REFS.kitchen, label: 'Kitchen appliances' };

  it('names the revision seen in every change, and nothing else', () => {
    expect(homeOnlineSetInput({ kind: 'switch', on: true }, rev)).toEqual({
      action: 'switch',
      revision: rev,
      on: true,
    });
    expect(homeOnlineSetInput({ kind: 'enable', ...kitchen, on: false }, rev)).toEqual({
      action: 'enable',
      revision: rev,
      account: MEDIA_REFS.kitchen,
      on: false,
    });
    expect(homeOnlineSetInput({ kind: 'renew', ...kitchen, days: 365 }, rev)).toEqual({
      action: 'renew',
      revision: rev,
      account: MEDIA_REFS.kitchen,
      days: 365,
    });
    for (const kind of ['revoke', 'forget'] as const)
      expect(homeOnlineSetInput({ kind, ...kitchen }, rev)).toEqual({
        action: kind,
        revision: rev,
        account: MEDIA_REFS.kitchen,
      });
  });

  it('refuses to build a change the contract wouldn’t take', () => {
    expect(() => homeOnlineSetInput({ kind: 'switch', on: true }, 'not-a-revision')).toThrow();
    expect(() => homeOnlineSetInput({ kind: 'renew', ...kitchen, days: 400 as never }, rev)).toThrow();
    expect(() => homeOnlineSetInput({ kind: 'revoke', account: 'kitchen', label: 'Kitchen' }, rev)).toThrow();
  });

  it('says every refusal in English and Dutch', () => {
    for (const why of ONLINE_SET_REFUSALS) {
      expect(homeOnlineRefusalText(why)).not.toBe('');
      expect(homeOnlineRefusalText(why, { locale: 'nl' })).not.toBe(homeOnlineRefusalText(why));
    }
    expect(homeOnlineRefusalText('too_many')).toContain(String(ONLINE_ACCOUNTS_MAX));
    expect(NL.signIn.title).not.toBe(W.signIn.title);
  });

  it('says an older Home box that doesn’t know the calls has no online accounts yet', () => {
    const unknown = new HomeBoxV2Error({ code: 'unknown_call', call: 'online' });
    expect(homeOnlineErrorText(unknown)).toBe(W.access.older);
  });
});
