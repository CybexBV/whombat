import { HOUSE_PRESENCE_STALE_MS } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import {
  decideFromFix,
  decideFromRegionEvent,
  PRESENCE_MAX_HOUSES,
  PRESENCE_RENEW_AFTER_MS,
  type PresenceTarget,
  parsePresenceRegionId,
  planPresenceReport,
  presenceOuterRadiusM,
  presenceRegionId,
  presenceRegions,
  presenceSwitchView,
  withSeen,
  withSent,
} from './model';

/** A made-up house at 52° N, 5° E with a 150 m circle (the outer one is 180 m). */
const SPOT = { lat: 52, lon: 5, radiusM: 150 };
const M_PER_DEG_LAT = 111_195;
/** A fix this many metres north of the house. */
const north = (m: number, accuracyM = 10) => ({
  lat: SPOT.lat + m / M_PER_DEG_LAT,
  lon: SPOT.lon,
  accuracyM,
});

const target = (over: Partial<PresenceTarget> = {}): PresenceTarget => ({
  key: 'org_a/dev_home',
  orgId: 'org_a',
  device: 'dev_home',
  peerId: 'peer_home',
  registry: 'acct_1',
  community: false,
  burrow: 'thuis',
  houseId: 'hse_1',
  spot: SPOT,
  seen: null,
  sent: null,
  backgroundTold: true,
  reporter: null,
  ...over,
});

const H = 60 * 60 * 1000;
const T0 = Date.parse('2026-12-04T08:00:00Z');

describe('the circles the phone watches', () => {
  it('watches arrivals on the house’s circle and departures on the circle plus the margin', () => {
    const [inner, outer] = presenceRegions([target()]);
    expect(inner).toMatchObject({ radius: 150, notifyOnEnter: true, notifyOnExit: false });
    expect(outer).toMatchObject({
      radius: presenceOuterRadiusM(150),
      notifyOnEnter: false,
      notifyOnExit: true,
    });
    expect(presenceOuterRadiusM(150)).toBe(180);
    expect(parsePresenceRegionId(inner?.identifier ?? '')).toEqual({ ring: 'inner', key: 'org_a/dev_home' });
    expect(parsePresenceRegionId('someone-else')).toBeNull();
  });

  it('keeps one house per Whombat apart and stops at what iPhone can watch', () => {
    const many = Array.from({ length: PRESENCE_MAX_HOUSES + 2 }, (_, i) =>
      target({ key: `org_a/dev_${i}`, device: `dev_${i}` }),
    );
    const regions = presenceRegions(many);
    expect(regions).toHaveLength(PRESENCE_MAX_HOUSES * 2);
    expect(new Set(regions.map((r) => r.identifier)).size).toBe(regions.length);
    expect(regions[0]?.identifier).toBe(presenceRegionId('inner', 'org_a/dev_0'));
  });
});

describe('what a geofence event means', () => {
  it('is Home on arriving inside the inner circle and Away on leaving the outer one', () => {
    expect(decideFromRegionEvent({ ring: 'inner', event: 'enter', spot: SPOT, current: 'away' })).toBe(
      'home',
    );
    expect(decideFromRegionEvent({ ring: 'outer', event: 'exit', spot: SPOT, current: 'home' })).toBe('away');
    expect(decideFromRegionEvent({ ring: 'inner', event: 'enter', spot: SPOT, current: null })).toBe('home');
  });

  it('decides nothing new in the margin between the circles', () => {
    expect(decideFromRegionEvent({ ring: 'inner', event: 'exit', spot: SPOT, current: 'home' })).toBeNull();
    expect(decideFromRegionEvent({ ring: 'outer', event: 'enter', spot: SPOT, current: 'away' })).toBeNull();
    expect(decideFromRegionEvent({ ring: 'outer', event: 'enter', spot: SPOT, current: 'home' })).toBe(
      'home',
    );
    expect(decideFromRegionEvent({ ring: 'inner', event: 'exit', spot: SPOT, current: 'away' })).toBe('away');
    expect(decideFromRegionEvent({ ring: 'inner', event: 'exit', spot: SPOT, current: null })).toBeNull();
  });

  it('lets a clear fix overrule a jumpy event, but not a fix in the margin', () => {
    // The OS says it left, but a good fix puts the phone 40 m from the house.
    expect(
      decideFromRegionEvent({ ring: 'outer', event: 'exit', spot: SPOT, current: 'home', fix: north(40) }),
    ).toBe('home');
    // The OS says it arrived, a good fix says 400 m away.
    expect(
      decideFromRegionEvent({ ring: 'inner', event: 'enter', spot: SPOT, current: 'away', fix: north(400) }),
    ).toBe('away');
    // A fix in the margin can't tell: the crossing stands.
    expect(
      decideFromRegionEvent({ ring: 'outer', event: 'exit', spot: SPOT, current: 'home', fix: north(165) }),
    ).toBe('away');
    // A rough fix is no help: the crossing stands.
    expect(
      decideFromRegionEvent({
        ring: 'outer',
        event: 'exit',
        spot: SPOT,
        current: 'home',
        fix: north(40, 900),
      }),
    ).toBe('away');
  });

  it('decides a single fix with the box’s margin and accuracy rules', () => {
    expect(decideFromFix(SPOT, north(20), null)).toBe('home');
    expect(decideFromFix(SPOT, north(2000), null)).toBe('away');
    expect(decideFromFix(SPOT, north(165), 'home')).toBe('home');
    expect(decideFromFix(SPOT, north(100, 500), null)).toBeNull();
  });
});

describe('when a report goes to the box', () => {
  it('sends the first state, then only a change', () => {
    let t = withSeen(target(), 'home', T0);
    const first = planPresenceReport(t, T0);
    expect(first).toMatchObject({
      reason: 'first',
      body: { state: 'home', seenAt: new Date(T0).toISOString() },
    });
    t = withSent(t, first?.body ?? {});
    // The same state seen again, every few minutes: nothing goes out.
    for (const m of [5, 30, 90]) {
      t = withSeen(t, 'home', T0 + m * 60_000);
      expect(planPresenceReport(t, T0 + m * 60_000), `${m} min`).toBeNull();
    }
    t = withSeen(t, 'away', T0 + 2 * H);
    expect(planPresenceReport(t, T0 + 2 * H)).toMatchObject({ reason: 'changed', body: { state: 'away' } });
  });

  it('renews a report three hours old when the phone saw the state again', () => {
    let t = withSent(withSeen(target(), 'home', T0), { state: 'home', seenAt: new Date(T0).toISOString() });
    t = withSeen(t, 'home', T0 + PRESENCE_RENEW_AFTER_MS - 1);
    expect(planPresenceReport(t, T0 + PRESENCE_RENEW_AFTER_MS)).toBeNull();
    t = withSeen(t, 'home', T0 + PRESENCE_RENEW_AFTER_MS);
    expect(planPresenceReport(t, T0 + PRESENCE_RENEW_AFTER_MS)).toMatchObject({ reason: 'renewal' });
    // Renewals keep the box under its 12 hours.
    expect(PRESENCE_RENEW_AFTER_MS * 3).toBeLessThan(HOUSE_PRESENCE_STALE_MS);
  });

  it('doesn’t send what the box would count as not known on arrival', () => {
    const t = withSeen(target(), 'away', T0);
    expect(planPresenceReport(t, T0 + HOUSE_PRESENCE_STALE_MS)).toBeNull();
  });

  it('tells the box when background location changed, with or without a state', () => {
    const t = withSent(withSeen(target(), 'home', T0), { state: 'home', seenAt: new Date(T0).toISOString() });
    expect(planPresenceReport(t, T0, { backgroundAllowed: false })).toEqual({
      body: { backgroundAllowed: false },
      reason: 'background',
    });
    expect(planPresenceReport(t, T0, { backgroundAllowed: true })).toBeNull();
    const changed = withSeen(t, 'away', T0 + H);
    expect(planPresenceReport(changed, T0 + H, { backgroundAllowed: false })?.body).toEqual({
      state: 'away',
      seenAt: new Date(T0 + H).toISOString(),
      backgroundAllowed: false,
    });
  });

  it('keeps the newest of what was seen, whatever order it arrives in', () => {
    const t = withSeen(withSeen(target(), 'away', T0 + H), 'home', T0);
    expect(t.seen).toEqual({ state: 'away', at: T0 + H });
  });
});

describe('the sharing switch', () => {
  const base = {
    loading: false,
    owner: false,
    spot: SPOT,
    sharing: false,
    watching: false,
    access: 'always' as const,
  };

  it('waits for the box and the phone, and has nothing to share without the house’s circle', () => {
    expect(presenceSwitchView({ ...base, loading: true })).toEqual({ kind: 'loading' });
    expect(presenceSwitchView({ ...base, access: null })).toEqual({ kind: 'loading' });
    expect(presenceSwitchView({ ...base, spot: null, owner: true })).toEqual({
      kind: 'no_spot',
      owner: true,
    });
    expect(presenceSwitchView({ ...base, access: 'unavailable' })).toEqual({ kind: 'unavailable' });
  });

  it('is on only when the box shares and this phone watches', () => {
    expect(presenceSwitchView({ ...base, sharing: true, watching: true })).toMatchObject({
      on: true,
      problem: null,
    });
    expect(presenceSwitchView({ ...base, sharing: true })).toMatchObject({ on: false, elsewhere: true });
    expect(presenceSwitchView(base)).toMatchObject({ on: false, elsewhere: false, problem: null });
  });

  it('says why Home or Away can’t work, or works only while the app is open', () => {
    expect(presenceSwitchView({ ...base, access: 'denied' })).toMatchObject({ problem: 'denied' });
    expect(presenceSwitchView({ ...base, access: 'services_off' })).toMatchObject({
      problem: 'services_off',
    });
    expect(presenceSwitchView({ ...base, access: 'approximate' })).toMatchObject({ problem: 'approximate' });
    expect(
      presenceSwitchView({ ...base, sharing: true, watching: true, access: 'while_using' }),
    ).toMatchObject({ on: true, problem: 'background' });
    // Before it is on, “only while open” isn't a problem yet: turning it on asks.
    expect(presenceSwitchView({ ...base, access: 'while_using' })).toMatchObject({ problem: null });
  });
});
