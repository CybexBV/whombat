import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, MEDIA_ANSWERS, MEDIA_REFS } from '../src/v2/examples.js';
import {
  askerRefusal,
  HOME_CALLS,
  HOME_ONLINE_SERVICES_MINOR,
  ONLINE_CALL_NAMES,
  ONLINE_CALL_ROUTES,
  ONLINE_SET_REFUSALS,
  OnlineAccountRow,
  OnlineApplianceRow,
  OnlineOutput,
  OnlineSetOutput,
  onlineReadsLeft,
  onlineSetRefusal,
  onlineView,
  readCall,
} from '../src/v2/index.js';

const AT = HOME_ONLINE_SERVICES_MINOR;
const listed = CALL_EXAMPLES.online.output;
const account = listed.accounts[0];
const DISHWASHER = {
  appliance: MEDIA_REFS.dishwasher,
  kind: 'dishwasher',
  connected: true,
  operation: 'run',
  door: 'locked',
  remoteControl: true,
  remoteStart: false,
  localControl: false,
  unsupported: 3,
  observed: '2026-12-17T20:05:00+01:00',
  fresh: true,
} as const;
const ACTIVE = {
  ...account,
  status: 'active',
  granted: ['identify', 'monitor'],
  signedIn: '2026-12-01T10:00:00+01:00',
  lastSuccess: '2026-12-17T20:05:00+01:00',
  quota: { perDay: 300, perMinute: 6, usedToday: 41 },
  appliances: [DISHWASHER],
} as const;

describe('Home API 2.35: online accounts', () => {
  it('is the owner’s alone, at home or on the box’s own Link', () => {
    for (const name of ONLINE_CALL_NAMES) {
      expect(HOME_CALLS[name].need).toBe('owner');
      expect(HOME_CALLS[name].screens).toBe(false);
      expect(HOME_CALLS[name].agents).toBe(false);
      expect(askerRefusal(name, { who: 'person', role: 'admin' })).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
    }
    expect(ONLINE_CALL_ROUTES).toEqual(['home_network', 'own_link']);
    expect(onlineView(AT, { role: 'owner', route: 'own_link' })).toBe(true);
    expect(onlineView(AT, { role: 'owner', route: 'whombat' })).toBe(false);
    expect(onlineView(AT, { role: 'admin', route: 'home_network' })).toBe(false);
    expect(onlineView(AT - 1, { role: 'owner', route: 'home_network' })).toBe(false);
    expect(OnlineOutput.parse({ status: 'refused', why: 'route' })).toEqual({
      status: 'refused',
      why: 'route',
    });
  });

  it('offers no sign-in, and never shows an account it can’t sign in as ready', () => {
    expect(OnlineOutput.parse(listed)).toEqual(listed);
    expect(listed.providers[0]?.signIn).toBe('not_offered');
    for (const signIn of ['device_code', 'available', 'signed_in']) {
      const providers = [{ ...listed.providers[0], signIn }];
      expect(OnlineOutput.safeParse({ ...listed, providers }).success, signIn).toBe(false);
    }
    expect(OnlineAccountRow.safeParse({ ...account, status: 'active' }).success).toBe(false);
    expect(OnlineAccountRow.parse(ACTIVE)).toEqual(ACTIVE);
    expect(onlineReadsLeft(OnlineAccountRow.parse(ACTIVE))).toBe(259);
  });

  it('asks for reads only, and keeps what the provider granted beyond them unused', () => {
    expect(OnlineAccountRow.safeParse({ ...ACTIVE, requested: ['identify', 'control'] }).success).toBe(false);
    expect(OnlineAccountRow.safeParse({ ...ACTIVE, granted: ['identify', 'settings'] }).success).toBe(false);
    expect(OnlineAccountRow.safeParse({ ...ACTIVE, unused: ['settings'] }).success).toBe(true);
    expect(OnlineAccountRow.safeParse({ ...ACTIVE, unused: ['monitor'] }).success).toBe(false);
    // Asking for a write scope is an owner's refusal with a reason, never narrowed in silence.
    const create = {
      action: 'create',
      revision: MEDIA_REFS.online,
      provider: 'home_connect',
      label: 'Kitchen',
      scopes: ['monitor', 'control'],
    };
    expect(readCall('home_box', 'online.set', create, AT, AT).ok).toBe(true);
    expect(OnlineSetOutput.parse(MEDIA_ANSWERS.onlineWriteScope)).toEqual(MEDIA_ANSWERS.onlineWriteScope);
  });

  it('keeps a revoked account accounted for, off, until forgotten', () => {
    const revoked = {
      ...ACTIVE,
      status: 'revoked',
      on: false,
      revoked: { at: '2026-12-17T20:20:00+01:00', by: 'owner' },
      appliances: [],
    };
    expect(OnlineAccountRow.safeParse(revoked).success).toBe(true);
    expect(OnlineAccountRow.safeParse({ ...revoked, on: true }).success).toBe(false);
    expect(OnlineAccountRow.safeParse({ ...revoked, revoked: null }).success).toBe(false);
    expect(
      OnlineAccountRow.safeParse({ ...revoked, revoked: { ...revoked.revoked, by: 'provider' } }).success,
    ).toBe(true);
    expect(OnlineAccountRow.safeParse({ ...ACTIVE, on: false }).success).toBe(false);
  });

  it('says why reads stopped: failure, backoff and quota', () => {
    const down = {
      ...ACTIVE,
      status: 'provider_down',
      failure: {
        code: 'timeout',
        since: '2026-12-17T19:00:00+01:00',
        count: 3,
        retryAt: '2026-12-17T19:07:00+01:00',
      },
    };
    expect(OnlineAccountRow.safeParse(down).success).toBe(true);
    const over = { ...ACTIVE, status: 'over_quota', quota: { perDay: 300, perMinute: 6, usedToday: 300 } };
    expect(OnlineAccountRow.safeParse(over).success).toBe(true);
    expect(OnlineAccountRow.safeParse({ ...over, quota: { ...over.quota, perDay: 501 } }).success).toBe(
      false,
    );
  });

  it('never repeats an old state for an appliance out of reach', () => {
    expect(OnlineApplianceRow.parse(DISHWASHER)).toEqual(DISHWASHER);
    const away = {
      ...DISHWASHER,
      connected: false,
      operation: null,
      door: null,
      remoteControl: null,
      remoteStart: null,
      localControl: null,
      fresh: false,
    };
    expect(OnlineApplianceRow.safeParse(away).success).toBe(true);
    expect(OnlineApplianceRow.safeParse({ ...away, operation: 'run' }).success).toBe(false);
    expect(OnlineApplianceRow.safeParse({ ...away, fresh: true }).success).toBe(false);
    expect(OnlineApplianceRow.safeParse({ ...DISHWASHER, haId: 'BOSCH-SMV-0001' }).success).toBe(false);
  });

  it('carries no secret in or out', () => {
    for (const extra of [
      { secretRef: 'os_00' },
      { accessToken: 'x' },
      { refreshToken: 'x' },
      { clientId: 'x' },
    ]) {
      expect(OnlineAccountRow.safeParse({ ...ACTIVE, ...extra }).success, Object.keys(extra)[0]).toBe(false);
    }
    const renew = CALL_EXAMPLES['online.set'].input;
    expect(readCall('home_box', 'online.set', { ...renew, token: 'invented' }, AT, AT).ok).toBe(false);
  });

  it('refuses a change to accounts that changed since, with the revision now', () => {
    expect(OnlineSetOutput.parse(MEDIA_ANSWERS.onlineStale)).toEqual(MEDIA_ANSWERS.onlineStale);
    expect(OnlineSetOutput.safeParse({ ...MEDIA_ANSWERS.onlineStale, revision: null }).success).toBe(false);
    expect(OnlineSetOutput.safeParse({ status: 'refused', why: 'unreadable', revision: null }).success).toBe(
      true,
    );
    expect(
      OnlineSetOutput.safeParse({ status: 'refused', why: 'route', revision: MEDIA_REFS.online }).success,
    ).toBe(false);
  });

  it('hears each reason of the Home box’s account registry as one of the contract’s', () => {
    const registry = {
      unreadable: 'unreadable',
      scope_not_offered: 'scope_not_offered',
      too_many_accounts: 'too_many',
      unknown_account: 'unknown_account',
      revoked: 'revoked',
      not_revoked: 'not_revoked',
      unknown_provider: 'stale',
      no_scope: 'stale',
      consent_out_of_range: 'stale',
      quota_out_of_range: 'stale',
      bad_label: 'stale',
      bad_id: 'stale',
    } as const;
    for (const [why, heard] of Object.entries(registry)) {
      expect(onlineSetRefusal(why), why).toBe(heard);
      expect(ONLINE_SET_REFUSALS).toContain(onlineSetRefusal(why));
    }
    expect(onlineSetRefusal('hasOwnProperty')).toBe('stale');
  });
});
