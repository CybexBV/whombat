import type { UpdateFacts } from '@whombat/control-contracts/local';
import { describe, expect, it, vi } from 'vitest';
import { BEFORE_FIRST_RELEASE, ReleaseCompatibility, rollbackTarget } from './release-compatibility';

const OLD = 'whombat-20261121.4';
const ME = 'whombat-20261122.1';
const NEXT = 'whombat-20261123.2';

const facts = (over: Partial<UpdateFacts>): UpdateFacts => ({
  state: 'Healthy',
  current: ME,
  candidate: null,
  lastCheckedAt: null,
  deferredReason: null,
  failure: null,
  ...over,
});

const at = '2026-11-22T06:00:00Z';

describe('rollbackTarget', () => {
  it.each([
    [
      'this release being tried: the current one',
      facts({ state: 'Verifying', current: OLD, candidate: ME }),
      ME,
      { kind: 'release', id: OLD },
    ],
    [
      'current: where its last update came from',
      facts({ lastUpdate: { release: ME, from: OLD, at } }),
      ME,
      { kind: 'release', id: OLD },
    ],
    // A newer release being staged meanwhile doesn't change where this one goes back to.
    [
      'current, a newer one staged',
      facts({ lastUpdate: { release: ME, from: OLD, at }, candidate: NEXT }),
      ME,
      { kind: 'release', id: OLD },
    ],
    ['never updated', facts({}), ME, { kind: 'none' }],
    ['an update from nowhere', facts({ lastUpdate: { release: ME, from: null, at } }), ME, { kind: 'none' }],
    // No update helper started this runtime, so no manager rolls it back.
    [
      'a runtime naming no release',
      facts({ lastUpdate: { release: ME, from: OLD, at } }),
      null,
      { kind: 'none' },
    ],
    ['no facts yet', null, ME, { kind: 'unknown' }],
    // Started before the update helper recorded the box's release: it is restarted with its own id once it did.
    ['before the box’s release was recorded', facts({}), BEFORE_FIRST_RELEASE, { kind: 'unknown' }],
    // Back after a failed update of the next release, or a fallback at boot: the last update isn't its own.
    [
      'back after the next release failed',
      facts({ lastUpdate: { release: NEXT, from: ME, at } }),
      ME,
      { kind: 'unknown' },
    ],
    ['another release current', facts({ current: OLD }), ME, { kind: 'unknown' }],
  ] as const)('%s', (_, update, me, target) => {
    expect(rollbackTarget(update, me)).toEqual(target);
  });
});

describe('ReleaseCompatibility', () => {
  const production = { NODE_ENV: 'production' as const, WHOMBAT_RELEASE_ID: ME };

  it('follows the rollback target and remembers which releases recorded themselves', async () => {
    const lookup = vi.fn(async (id: string) => id === ME);
    const gate = new ReleaseCompatibility(production, lookup);
    // No facts yet from the manager.
    expect(await gate.recorded()).toBe(false);
    let update = facts({ lastUpdate: { release: ME, from: OLD, at } });
    gate.follow(() => update);
    expect(await gate.recorded()).toBe(false);
    // The next release, being tried and then current, goes back to this one, which recorded itself.
    const next = new ReleaseCompatibility({ ...production, WHOMBAT_RELEASE_ID: NEXT }, lookup);
    next.follow(() => update);
    update = facts({ state: 'Verifying', current: ME, candidate: NEXT });
    expect(await next.recorded()).toBe(true);
    update = facts({ current: NEXT, lastUpdate: { release: NEXT, from: ME, at } });
    expect(await next.recorded()).toBe(true);
    // A recorded release is read once.
    expect(await next.recorded()).toBe(true);
    expect(lookup.mock.calls).toEqual([[OLD], [ME]]);
    // Back on this release after the next one failed: they wait again.
    update = facts({ current: ME, lastUpdate: { release: NEXT, from: ME, at } });
    expect(await gate.recorded()).toBe(false);
  });

  it('is on in development, tests and with nothing to go back to; waits before the box’s release was recorded', async () => {
    const lookup = vi.fn(async () => false);
    expect(await new ReleaseCompatibility({ NODE_ENV: 'development' }, lookup).recorded()).toBe(true);
    expect(await new ReleaseCompatibility({ NODE_ENV: 'test' }, lookup).recorded()).toBe(true);
    const gate = new ReleaseCompatibility(production, lookup);
    gate.follow(() => facts({}));
    expect(await gate.recorded()).toBe(true);
    // A production runtime no update helper started never hears the manager's update facts, and is on all the same.
    expect(await new ReleaseCompatibility({ NODE_ENV: 'production' }, lookup).recorded()).toBe(true);
    expect(
      await new ReleaseCompatibility({ NODE_ENV: 'production', WHOMBAT_RELEASE_ID: ' ' }, lookup).recorded(),
    ).toBe(true);
    const early = new ReleaseCompatibility(
      { NODE_ENV: 'production', WHOMBAT_RELEASE_ID: BEFORE_FIRST_RELEASE },
      lookup,
    );
    early.follow(() => facts({}));
    expect(await early.recorded()).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('only remembers successful checks for the same schema and release', async () => {
    const schema = vi.fn(async (id: string) => (id === OLD ? '0042_first' : null));
    const releases = new ReleaseCompatibility(production, async () => true, schema);
    let from = OLD;
    releases.follow(() => facts({ lastUpdate: { release: ME, from, at } }));
    schema.mockResolvedValueOnce(null);
    expect(await releases.schemaReady('0042_first')).toBe(false);
    expect(await releases.schemaReady('0042_first')).toBe(true);
    expect(await releases.schemaReady('0042_first')).toBe(true);
    expect(schema).toHaveBeenCalledTimes(2);
    expect(await releases.schemaReady('0043_second')).toBe(false);
    expect(await releases.schemaReady(() => null)).toBe(false);
    from = NEXT;
    expect(await releases.schemaReady('0042_first')).toBe(false);
    expect(schema).toHaveBeenLastCalledWith(NEXT);
  });

  it('handles mixed legacy, null-schema and unrecorded fallback releases without leaking cache', async () => {
    const LEGACY = 'whombat-20261115.1';
    const UNRECORDED = 'whombat-20261101.1';
    const known = vi.fn(async (id: string) => id !== UNRECORDED);
    const schema = vi.fn(async (id: string) => {
      if (id === LEGACY) return null;
      if (id === OLD) return '0051_members_channels';
      return null;
    });
    const releases = new ReleaseCompatibility(production, known, schema);
    let update: UpdateFacts | null = null;
    releases.follow(() => update);

    // No facts yet: neither recorded nor schema checks pass.
    expect(await releases.recorded()).toBe(false);
    expect(await releases.schemaReady('0017_findmy_places')).toBe(false);

    // Unrecorded release: closed for both recorded and schema checks.
    update = facts({ lastUpdate: { release: ME, from: UNRECORDED, at } });
    expect(await releases.recorded()).toBe(false);
    expect(await releases.schemaReady('0017_findmy_places')).toBe(false);

    // Legacy recorded release with null schema: recorded() passes, schema gates stay closed.
    update = facts({ lastUpdate: { release: ME, from: LEGACY, at } });
    expect(await releases.recorded()).toBe(true);
    expect(await releases.schemaReady('0017_findmy_places')).toBe(false);
    expect(await releases.schemaReady('0048_restore_tests')).toBe(false);

    // Newer recorded fallback opens earlier markers while keeping later markers closed.
    update = facts({ lastUpdate: { release: ME, from: OLD, at } });
    expect(await releases.recorded()).toBe(true);
    expect(await releases.schemaReady('0017_findmy_places')).toBe(true);
    expect(await releases.schemaReady('0048_restore_tests')).toBe(true);
    expect(await releases.schemaReady('0051_members_channels')).toBe(true);
    expect(await releases.schemaReady('0055_channel_access')).toBe(false);

    // Switching back to the legacy release or a rolled-back state closes schema gates again.
    update = facts({ lastUpdate: { release: ME, from: LEGACY, at } });
    expect(await releases.recorded()).toBe(true);
    expect(await releases.schemaReady('0017_findmy_places')).toBe(false);
    update = facts({ current: ME, lastUpdate: { release: NEXT, from: ME, at } });
    expect(await releases.recorded()).toBe(false);
    expect(await releases.schemaReady('0017_findmy_places')).toBe(false);
  });
});
