import { ApplianceStatusOutput, type BackupOffsite } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { type HomeAppApi, homeAppApi } from '../homeBoxApp/api';
import { createFakeHomeApp } from '../homeBoxApp/fake';
import { createFakeSession } from '../session/fake-session';
import { createFakeApplianceStatus, type FakeApplianceStatusOptions, fakeApplianceStatus } from './fake';
import { readHomeHealth, readWhombatHealth } from './index';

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

describe('readHomeHealth', () => {
  it('reads all-fine Home health for owner and non-owner', async () => {
    const fake = createFakeHomeApp({ as: 'owner', health: 'fine', now: () => new Date(FIXED_NOW()) });
    const api = homeAppApi(() => fake.session);

    await expect(readHomeHealth(api, { owner: true })).resolves.toEqual({
      devices: { notResponding: 0, batteryLow: 0 },
      joinsWaiting: 0,
      paused: null,
    });
  });

  it('reads the opt-in attention scenario (2 devices not responding and 1 person waiting)', async () => {
    const fake = createFakeHomeApp({ as: 'owner', health: 'attention', now: () => new Date(FIXED_NOW()) });
    const api = homeAppApi(() => fake.session);

    await expect(readHomeHealth(api, { owner: true })).resolves.toEqual({
      devices: { notResponding: 2, batteryLow: 0 },
      joinsWaiting: 1,
      paused: null,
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
    const asOwner = await readHomeHealth(spyingApi, { owner: true });
    expect(asOwner).toEqual({
      devices: { notResponding: 2, batteryLow: 0 },
      joinsWaiting: 1,
      paused: null,
    });
    expect(calls).toEqual(['overview', 'joins']);

    // A member session asked with owner: true still returns overview health with 0 joins on not_allowed.
    const memberFake = createFakeHomeApp({
      as: 'member',
      health: 'attention',
      now: () => new Date(FIXED_NOW()),
    });
    const memberApi = homeAppApi(() => memberFake.session);
    await expect(readHomeHealth(memberApi, { owner: true })).resolves.toEqual({
      devices: { notResponding: 2, batteryLow: 0 },
      joinsWaiting: 0,
      paused: null,
    });
  });

  it('returns null devices for a Home box below Home API 2.8', async () => {
    const fake = createFakeHomeApp({ as: 'owner', health: 'legacy', now: () => new Date(FIXED_NOW()) });
    const api = homeAppApi(() => fake.session);

    await expect(readHomeHealth(api, { owner: true })).resolves.toEqual({
      devices: null,
      joinsWaiting: 0,
      paused: null,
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

  it('preserves default fake Linden Lane health when no override is given', async () => {
    const fake = createFakeHomeApp({ as: 'owner', now: () => new Date(FIXED_NOW()) });
    const api = homeAppApi(() => fake.session);

    await expect(readHomeHealth(api, { owner: true })).resolves.toEqual({
      devices: { notResponding: 1, batteryLow: 2 },
      joinsWaiting: 1,
      paused: null,
    });
  });

  it('returns null without throwing when unreachable or timed out', async () => {
    const fake = createFakeHomeApp({ as: 'owner', health: 'fine', now: () => new Date(FIXED_NOW()) });
    fake.setReachable(false);
    const unreachableApi = homeAppApi(() => fake.session);
    await expect(readHomeHealth(unreachableApi, { owner: true })).resolves.toBeNull();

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
});
