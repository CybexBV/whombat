import { ApplianceStatusOutput, type BackupOffsite } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { type HomeAppApi, homeAppApi } from '../homeBoxApp/api';
import { createFakeHomeApp } from '../homeBoxApp/fake';
import { createFakeSession } from '../session/fake-session';
import { createFakeApplianceStatus, type FakeApplianceStatusOptions, fakeApplianceStatus } from './fake';
import { HOME_BACKUP_LATE_MS, homeBoxHealthOf, readHomeHealth, readWhombatHealth } from './index';

const FIXED_NOW = () => Date.parse('2026-12-11T18:00:00Z');

function sessionWithStatus(options?: FakeApplianceStatusOptions) {
  const status = createFakeApplianceStatus({ now: FIXED_NOW, ...options });
  const { session } = createFakeSession({
    handle: async (op, input) =>
      status.call(op, input) ?? {
        status: 404,
        body: { error: { code: 'unknown_op', message: `Unknown op ${op}.` } },
      },
  });
  session.connect();
  return session;
}

describe('readWhombatHealth', () => {
  it('reads all-fine backup and update health over an open session', async () => {
    const raw = fakeApplianceStatus({ now: FIXED_NOW });
    expect(ApplianceStatusOutput.safeParse(raw).success).toBe(true);

    const session = sessionWithStatus();
    try {
      const health = await readWhombatHealth(session);
      expect(health).toEqual({
        backup: {
          state: 'ok',
          lastGoodAt: '2026-12-11T16:00:00.000Z',
          awayFailing: false,
        },
        update: {
          waiting: false,
          version: null,
        },
      });
    } finally {
      session.close();
    }
  });

  it('reads the opt-in attention scenario (failing away copy and update waiting)', async () => {
    const raw = fakeApplianceStatus({ scenario: 'attention', now: FIXED_NOW });
    expect(ApplianceStatusOutput.safeParse(raw).success).toBe(true);

    const session = sessionWithStatus({ scenario: 'attention' });
    try {
      const health = await readWhombatHealth(session);
      expect(health).toEqual({
        backup: {
          state: 'ok',
          lastGoodAt: '2026-12-11T16:00:00.000Z',
          awayFailing: true,
        },
        update: {
          waiting: true,
          version: '2026.12.2',
        },
      });
    } finally {
      session.close();
    }
  });

  it('maps failing, late, off and pending backup states', async () => {
    const failing = sessionWithStatus({
      backup: {
        state: 'failing',
        lastSuccessAt: '2026-12-09T03:00:00.000Z',
        lastFailure: {
          at: '2026-12-11T17:00:00.000Z',
          stage: 'upload',
          reason: 'Destination did not answer.',
        },
      },
    });
    const late = sessionWithStatus({
      backup: { state: 'stale', lastSuccessAt: '2026-12-08T03:00:00.000Z' },
    });
    const off = sessionWithStatus({
      backup: { state: 'unprotected', lastSuccessAt: null, ageS: null, recoverable: false },
    });
    const pending = sessionWithStatus({
      backup: { state: 'pending', lastSuccessAt: null, ageS: null, recoverable: false },
    });
    try {
      expect((await readWhombatHealth(failing))?.backup).toEqual({
        state: 'failing',
        lastGoodAt: '2026-12-09T03:00:00.000Z',
        awayFailing: false,
      });
      expect((await readWhombatHealth(late))?.backup).toEqual({
        state: 'late',
        lastGoodAt: '2026-12-08T03:00:00.000Z',
        awayFailing: false,
      });
      expect((await readWhombatHealth(off))?.backup).toEqual({
        state: 'off',
        lastGoodAt: null,
        awayFailing: false,
      });
      expect((await readWhombatHealth(pending))?.backup).toEqual({
        state: 'ok',
        lastGoodAt: null,
        awayFailing: false,
      });
    } finally {
      failing.close();
      late.close();
      off.close();
      pending.close();
    }
  });

  it('marks awayFailing for failing, read-only and held copies away from home', async () => {
    const baseLink = {
      quotaBytes: 50_000_000_000,
      usedBytes: 12_000_000_000,
      readOnly: false,
      deleteAt: null,
      heldUntil: null,
    };
    const baseOffsite: BackupOffsite = {
      provider: 'link',
      display: 'Whombat Link',
      endpoint: '',
      bucket: '',
      folder: '',
      region: null,
      state: 'ok',
      configuredAt: '2026-11-20T03:00:00.000Z',
      lastCopyAt: '2026-12-11T03:10:00.000Z',
      newestInCopyAt: '2026-12-11T03:00:00.000Z',
      newestBackupAt: '2026-12-11T03:00:00.000Z',
      backupsInCopy: 12,
      failedAttempts: 0,
      lastFailure: null,
      nextTryAt: null,
      lastClearedAt: null,
      link: baseLink,
    };
    const healthy = sessionWithStatus({ backup: { offsite: baseOffsite } });
    const readOnly = sessionWithStatus({
      backup: {
        offsite: {
          ...baseOffsite,
          link: { ...baseLink, readOnly: true, deleteAt: '2027-01-10T03:00:00.000Z' },
        },
      },
    });
    const held = sessionWithStatus({
      backup: {
        offsite: {
          ...baseOffsite,
          state: 'behind',
          link: { ...baseLink, heldUntil: '2027-01-09T03:00:00.000Z' },
        },
      },
    });
    try {
      expect((await readWhombatHealth(healthy))?.backup.awayFailing).toBe(false);
      expect((await readWhombatHealth(readOnly))?.backup.awayFailing).toBe(true);
      expect((await readWhombatHealth(held))?.backup.awayFailing).toBe(true);
    } finally {
      healthy.close();
      readOnly.close();
      held.close();
    }
  });

  it('distinguishes updates waiting for owner or window from rollout, paused and short waits', async () => {
    const forWindow = sessionWithStatus({
      update: {
        state: 'Staged',
        candidate: '2026.12.3',
        waiting: {
          reason: 'window',
          since: '2026-12-11T15:00:00.000Z',
          until: '2026-12-12T03:00:00.000Z',
          blockers: [],
        },
      },
    });
    const rolloutOnly = sessionWithStatus({
      update: {
        state: 'Staged',
        candidate: '2026.12.3',
        waiting: {
          reason: 'window',
          since: '2026-12-11T15:00:00.000Z',
          until: '2026-12-12T03:00:00.000Z',
          rollout: true,
          blockers: [],
        },
      },
    });
    const paused = sessionWithStatus({
      update: {
        state: 'Staged',
        candidate: '2026.12.3',
        paused: true,
        waiting: { reason: 'owner', since: '2026-12-11T15:00:00.000Z', blockers: [] },
      },
    });
    const boundary = sessionWithStatus({
      update: {
        state: 'WaitingForSafeBoundary',
        candidate: '2026.12.3',
        waiting: { reason: 'boundary', since: '2026-12-11T17:55:00.000Z', blockers: [] },
      },
    });
    const unmanaged = sessionWithStatus({ update: null });
    try {
      expect((await readWhombatHealth(forWindow))?.update).toEqual({
        waiting: true,
        version: '2026.12.3',
      });
      expect((await readWhombatHealth(rolloutOnly))?.update).toEqual({
        waiting: false,
        version: null,
      });
      expect((await readWhombatHealth(paused))?.update).toEqual({
        waiting: false,
        version: null,
      });
      expect((await readWhombatHealth(boundary))?.update).toEqual({
        waiting: false,
        version: null,
      });
      expect((await readWhombatHealth(unmanaged))?.update).toEqual({
        waiting: false,
        version: null,
      });
    } finally {
      forWindow.close();
      rolloutOnly.close();
      paused.close();
      boundary.close();
      unmanaged.close();
    }
  });

  it('returns null without throwing for unknown_op, refusals, timeouts and closed sessions', async () => {
    const unknownOp = createFakeSession({
      handle: async () => ({
        status: 404,
        body: { error: { code: 'unknown_op', message: 'Unknown op.' } },
      }),
    }).session;
    unknownOp.connect();

    const forbidden = createFakeSession({
      handle: async () => ({
        status: 403,
        body: { error: { code: 'forbidden', message: 'Owner only.' } },
      }),
    }).session;
    forbidden.connect();

    const slow = createFakeSession({
      handle: () =>
        new Promise((resolve) => {
          setTimeout(() => resolve({ status: 200, body: fakeApplianceStatus({ now: FIXED_NOW }) }), 250);
        }),
    }).session;
    slow.connect();

    const closed = sessionWithStatus();
    closed.close();

    try {
      await expect(readWhombatHealth(unknownOp)).resolves.toBeNull();
      await expect(readWhombatHealth(forbidden)).resolves.toBeNull();
      await expect(readWhombatHealth(slow, { deadlineMs: 25 })).resolves.toBeNull();
      await expect(readWhombatHealth(closed)).resolves.toBeNull();
    } finally {
      unknownOp.close();
      forbidden.close();
      slow.close();
    }
  });
});

/** What the made-up home's settings say of itself to its owner: last night's backup, no update gone back. */
const LAST_NIGHT = { backup: { state: 'ok', lastAt: '2026-12-10T02:10:00.000Z' }, updateWentBack: false };

describe('readHomeHealth', () => {
  it('reads all-fine Home health for owner and non-owner', async () => {
    const fake = createFakeHomeApp({ as: 'owner', health: 'fine', now: () => new Date(FIXED_NOW()) });
    const api = homeAppApi(() => fake.session);

    await expect(readHomeHealth(api, { owner: true, now: FIXED_NOW })).resolves.toEqual({
      devices: { notResponding: 0, batteryLow: 0 },
      joinsWaiting: 0,
      paused: null,
      box: LAST_NIGHT,
    });
  });

  it('reads the opt-in attention scenario (2 devices not responding and 1 person waiting)', async () => {
    const fake = createFakeHomeApp({ as: 'owner', health: 'attention', now: () => new Date(FIXED_NOW()) });
    const api = homeAppApi(() => fake.session);

    await expect(readHomeHealth(api, { owner: true, now: FIXED_NOW })).resolves.toEqual({
      devices: { notResponding: 2, batteryLow: 0 },
      joinsWaiting: 1,
      paused: null,
      box: LAST_NIGHT,
    });
  });

  it('reads joins only when owner is true and keeps 0 for non-owners', async () => {
    const ownerFake = createFakeHomeApp({
      as: 'owner',
      health: 'attention',
      now: () => new Date(FIXED_NOW()),
    });
    const calls: string[] = [];
    const spyingApi: HomeAppApi = {
      call(call, input) {
        calls.push(call);
        return ownerFake.session.call(call, input);
      },
    };

    const asNonOwner = await readHomeHealth(spyingApi, { owner: false });
    expect(asNonOwner).toEqual({
      devices: { notResponding: 2, batteryLow: 0 },
      joinsWaiting: 0,
      paused: null,
    });
    expect(calls).toEqual(['overview']);

    calls.length = 0;
    const asOwner = await readHomeHealth(spyingApi, { owner: true, now: FIXED_NOW });
    expect(asOwner).toEqual({
      devices: { notResponding: 2, batteryLow: 0 },
      joinsWaiting: 1,
      paused: null,
      box: LAST_NIGHT,
    });
    expect(calls).toEqual(['overview', 'joins', 'settings']);

    // A member session asked with owner: true still returns overview health with 0 joins on not_allowed.
    const memberFake = createFakeHomeApp({
      as: 'member',
      health: 'attention',
      now: () => new Date(FIXED_NOW()),
    });
    const memberApi = homeAppApi(() => memberFake.session);
    await expect(readHomeHealth(memberApi, { owner: true, now: FIXED_NOW })).resolves.toEqual({
      devices: { notResponding: 2, batteryLow: 0 },
      joinsWaiting: 0,
      paused: null,
      box: null,
    });
  });

  it('returns null devices for a Home box below Home API 2.8', async () => {
    const fake = createFakeHomeApp({ as: 'owner', health: 'legacy', now: () => new Date(FIXED_NOW()) });
    const api = homeAppApi(() => fake.session);

    await expect(readHomeHealth(api, { owner: true, now: FIXED_NOW })).resolves.toEqual({
      devices: null,
      joinsWaiting: 0,
      paused: null,
      box: LAST_NIGHT,
    });
  });

  it('reports paused control with since and by', async () => {
    const fake = createFakeHomeApp({ as: 'owner', health: 'paused', now: () => new Date(FIXED_NOW()) });
    const api = homeAppApi(() => fake.session);

    const health = await readHomeHealth(api, { owner: false });
    expect(health).toEqual({
      devices: { notResponding: 0, batteryLow: 0 },
      joinsWaiting: 0,
      paused: {
        since: expect.any(String),
        by: 'Mara Okafor',
      },
    });
  });

  it('reads the opt-in backup scenario (a late nightly backup and an update that went back)', async () => {
    const fake = createFakeHomeApp({ as: 'owner', health: 'backup', now: () => new Date(FIXED_NOW()) });
    const api = homeAppApi(() => fake.session);

    const health = await readHomeHealth(api, { owner: true, now: FIXED_NOW });
    expect(health?.box).toEqual({
      backup: { state: 'late', lastAt: new Date(FIXED_NOW() - 60 * 3_600_000).toISOString() },
      updateWentBack: true,
    });
  });

  it('preserves default fake Linden Lane health when no override is given', async () => {
    const fake = createFakeHomeApp({ as: 'owner', now: () => new Date(FIXED_NOW()) });
    const api = homeAppApi(() => fake.session);

    await expect(readHomeHealth(api, { owner: true, now: FIXED_NOW })).resolves.toEqual({
      devices: { notResponding: 1, batteryLow: 2 },
      joinsWaiting: 1,
      paused: null,
      box: LAST_NIGHT,
    });
  });

  it('returns null without throwing when unreachable or timed out', async () => {
    const fake = createFakeHomeApp({ as: 'owner', health: 'fine', now: () => new Date(FIXED_NOW()) });
    fake.setReachable(false);
    const unreachableApi = homeAppApi(() => fake.session);
    await expect(readHomeHealth(unreachableApi, { owner: true, now: FIXED_NOW })).resolves.toBeNull();

    const slowOverview: HomeAppApi = {
      call: () => new Promise(() => {}),
    };
    await expect(readHomeHealth(slowOverview, { deadlineMs: 25, owner: true })).resolves.toBeNull();

    const okFake = createFakeHomeApp({ as: 'owner', health: 'fine', now: () => new Date(FIXED_NOW()) });
    const slowJoins: HomeAppApi = {
      call(call, input) {
        if (call === 'joins') return new Promise(() => {});
        return okFake.session.call(call, input);
      },
    };
    await expect(readHomeHealth(slowJoins, { deadlineMs: 25, owner: true })).resolves.toBeNull();
  });

  it('keeps the rest when the home says nothing of its backups and updates', async ({ onTestFinished }) => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const fake = createFakeHomeApp({ as: 'owner', health: 'attention', now: () => new Date(FIXED_NOW()) });
    const silent: HomeAppApi = {
      call(call, input) {
        if (call === 'settings') return new Promise(() => {});
        return fake.session.call(call, input);
      },
    };
    const health = readHomeHealth(silent, { deadlineMs: 25, owner: true });
    await vi.advanceTimersByTimeAsync(25);
    await expect(health).resolves.toEqual({
      devices: { notResponding: 2, batteryLow: 0 },
      joinsWaiting: 1,
      paused: null,
      box: null,
    });
  });
});

describe('homeBoxHealthOf', () => {
  const now = Date.parse('2026-12-12T18:00:00Z');
  const settings = (
    last: string | null,
    state: 'up_to_date' | 'available' | 'installing' | 'went_back',
    next = '2026-12-13T02:10:00Z',
  ) => ({
    backups: { last: last ? { at: last, bytes: 1 } : null, next },
    updates: { channel: 'stable' as const, state, available: null, checkedAt: null },
  });

  it('says a backup within two days is on time, an older one late and none as none', () => {
    expect(homeBoxHealthOf(settings('2026-12-12T02:10:00Z', 'up_to_date'), now).backup).toEqual({
      state: 'ok',
      lastAt: '2026-12-12T02:10:00Z',
    });
    const justLate = new Date(now - HOME_BACKUP_LATE_MS - 60_000).toISOString();
    expect(homeBoxHealthOf(settings(justLate, 'up_to_date'), now).backup.state).toBe('late');
    expect(homeBoxHealthOf(settings(null, 'up_to_date'), now).backup).toEqual({
      state: 'none',
      lastAt: null,
    });
  });

  it('judges by the home’s own clock when it is behind this app’s, as a demo world’s is', () => {
    // The home thinks it is 23 September: its last night's backup is on time there, however late it is here.
    const behind = settings('2026-09-23T01:10:00Z', 'up_to_date', '2026-09-24T01:10:00Z');
    expect(homeBoxHealthOf(behind, now).backup.state).toBe('ok');
  });

  it('says an update went back only when the home went back, not while one is ready or installs', () => {
    expect(homeBoxHealthOf(settings(null, 'went_back'), now).updateWentBack).toBe(true);
    for (const state of ['up_to_date', 'available', 'installing'] as const)
      expect(homeBoxHealthOf(settings(null, state), now).updateWentBack).toBe(false);
  });
});
