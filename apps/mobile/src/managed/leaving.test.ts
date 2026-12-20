/** What a switch leaves of the other Whombats, and what sign-out takes. */
import { defaultCrypto } from '@libp2p/noise/crypto';
import { createScopeGuard } from '@whombat/client/session';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type BoxCrypto, createSecureBox, memoryBoxDeps } from '../data/secureBox';
import { pushAddress } from '../push/elsewhereStore';
import { CappedRefs } from '../push/knownRefs';
import { clearWhombatIdentities } from '../ui/whombatIdentity';

const notificationsMock = vi.hoisted(() => ({
  setBadgeCountAsync: vi.fn(async () => true),
}));

vi.mock('expo-notifications', () => ({
  setBadgeCountAsync: notificationsMock.setBadgeCountAsync,
}));
vi.mock('../ui/whombatIdentity', () => ({ clearWhombatIdentities: vi.fn() }));

const { BOX_SCOPE_NAMES, phoneCache } = await import('./leaving');

import type { PhoneParts } from './leaving';

const crypto = defaultCrypto as unknown as BoxCrypto;
const LEAVING = 'managed:org_1/dev_a';
const OTHER = 'managed:org_1/dev_b';

async function phone() {
  const box = createSecureBox(memoryBoxDeps(crypto));
  for (const scope of [LEAVING, OTHER])
    for (const name of BOX_SCOPE_NAMES) await box.save(scope, name, [scope]);
  const pushRefs = new CappedRefs<string>(10);
  pushRefs.set('ref_1', 'gone');
  const parts = {
    box,
    notifications: { endAll: vi.fn(async () => {}) },
    activities: {
      active: vi.fn(async () => [
        { key: 'run_1', burrow: 'acme' },
        { key: 'run_2', burrow: 'elsewhere' },
      ]),
      end: vi.fn(async () => {}),
    },
    wipeShares: vi.fn(),
    pushRefs,
    sweepUploads: vi.fn(),
  } satisfies PhoneParts;
  const guard = createScopeGuard([phoneCache(parts, { scope: LEAVING, burrows: () => new Set(['acme']) })]);
  return { box, parts, guard };
}

describe('leaving a Whombat', () => {
  beforeEach(() => {
    notificationsMock.setBadgeCountAsync.mockClear();
    vi.mocked(clearWhombatIdentities).mockClear();
    pushAddress.set('this-phone');
  });

  it('keeps only drafts and navigation when switching away from a still-enrolled box', async () => {
    const { box, parts } = await phone();
    const cache = phoneCache(parts, { scope: LEAVING, burrows: () => new Set(), keepPlace: () => true });
    await cache.clear('scope_changed');
    for (const name of BOX_SCOPE_NAMES) {
      expect(await box.load(LEAVING, name)).toEqual(
        name === 'navigation' || name === 'drafts' ? [LEAVING] : null,
      );
    }
    await cache.clear('authz_changed');
    for (const name of BOX_SCOPE_NAMES) expect(await box.load(LEAVING, name)).toBeNull();
  });

  it('a switch drops only the Whombat being left, and still drops a waiting share', async () => {
    const { box, parts, guard } = await phone();
    await guard.clearAll('scope_changed');
    for (const name of BOX_SCOPE_NAMES) {
      expect(await box.load(LEAVING, name)).toBeNull();
      expect(await box.load(OTHER, name)).toEqual([OTHER]);
    }
    expect(parts.notifications.endAll).not.toHaveBeenCalled();
    expect(clearWhombatIdentities).not.toHaveBeenCalled();
    expect(notificationsMock.setBadgeCountAsync).not.toHaveBeenCalled();
    expect(parts.activities.end).toHaveBeenCalledTimes(1);
    expect(parts.activities.end).toHaveBeenCalledWith('run_1', 'acme');
    expect(parts.wipeShares).toHaveBeenCalledTimes(1);
    expect(parts.pushRefs.size).toBe(1);
  });

  it('sign-out takes everything: every copy and its key, notifications, shares, push refs and upload copies', async () => {
    const { box, parts, guard } = await phone();
    await guard.clearAll('signed_out');
    for (const name of BOX_SCOPE_NAMES) {
      expect(await box.load(LEAVING, name)).toBeNull();
      expect(await box.load(OTHER, name)).toBeNull();
    }
    expect(parts.notifications.endAll).toHaveBeenCalledTimes(1);
    expect(clearWhombatIdentities).toHaveBeenCalledOnce();
    expect(pushAddress.get()).toBeNull();
    expect(notificationsMock.setBadgeCountAsync).toHaveBeenCalledWith(0);
    expect(parts.wipeShares).toHaveBeenCalledTimes(1);
    expect(parts.pushRefs.size).toBe(0);
    expect(parts.sweepUploads).toHaveBeenCalledTimes(1);
  });

  it('revocation takes everything too', async () => {
    const { box, parts, guard } = await phone();
    await guard.clearAll('revoked');
    expect(await box.load(OTHER, BOX_SCOPE_NAMES[0])).toBeNull();
    expect(parts.notifications.endAll).toHaveBeenCalledTimes(1);
    expect(pushAddress.get()).toBe('this-phone');
    expect(notificationsMock.setBadgeCountAsync).toHaveBeenCalledWith(0);
    expect(parts.pushRefs.size).toBe(0);
  });
});
