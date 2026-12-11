import { type KnownAppliance, pushFromCode } from '@whombat/client/managed';
import { describe, expect, it } from 'vitest';
import type { ShadeNotification } from '../../modules/whombat-live';
import { pickApplianceForPushTap, sentHere, totalWaiting, waitingElsewhere } from './elsewhere';

const HERE = 'hereHereHereHereHere01';
const OFFICE = 'officeOfficeOfficeOff1';
const CABIN = 'cabinCabinCabinCabin01';

const n = (tag: string, extra: Partial<ShadeNotification> = {}): ShadeNotification => ({
  tag,
  postedAt: 1,
  kind: 'message',
  ref: `ref-${tag}`,
  ...extra,
});

describe('what waits on the other Whombats', () => {
  const shade = [
    n('a', { from: HERE }),
    n('b', { from: OFFICE }),
    n('c', { from: OFFICE, kind: 'approval' }),
    n('d', { from: CABIN }),
    n('e'),
  ];

  it('counts each other Whombat’s notifications and notes an approval', () => {
    const waiting = waitingElsewhere(shade, HERE);
    expect(waiting.get(OFFICE)).toEqual({ count: 2, approval: true });
    expect(waiting.get(CABIN)).toEqual({ count: 1, approval: false });
    expect(waiting.has(HERE)).toBe(false);
    expect(totalWaiting(waiting)).toBe(3);
  });

  it('takes a notification without a code as the open Whombat’s, as before', () => {
    expect(sentHere(n('e'), HERE)).toBe(true);
    expect(sentHere(n('b', { from: OFFICE }), HERE)).toBe(false);
  });

  it('counts nothing elsewhere and skips marked notifications while the phone doesn’t know its own address', () => {
    expect(totalWaiting(waitingElsewhere(shade, null))).toBe(0);
    expect(sentHere(n('b', { from: OFFICE }), null)).toBe(false);
    expect(sentHere(n('e'), null)).toBe(true);
  });
});

describe('pickApplianceForPushTap', () => {
  const boxA = { device: 'box-a', enrolled: true } as KnownAppliance;
  const boxB = { device: 'box-b', enrolled: true } as KnownAppliance;
  const boxUnenrolled = { device: 'box-c', enrolled: false } as KnownAppliance;
  const registry = {
    list: () => [boxA, boxB, boxUnenrolled],
    lastUsed: () => 'box-a',
    get: (device: string) => [boxA, boxB, boxUnenrolled].find((b) => b.device === device),
  };

  it('opens the pinned enrolled Whombat whose push code matches tapFrom instead of lastUsed', async () => {
    const token = 'device-push-token-1';
    const picked = await pickApplianceForPushTap(registry, pushFromCode(token, 'box-b'), async () => token);
    expect(picked?.device).toBe('box-b');
  });

  it('falls back to lastUsed when tapFrom is absent, unknown, or unenrolled', async () => {
    const token = 'device-push-token-1';
    expect((await pickApplianceForPushTap(registry, null, async () => token))?.device).toBe('box-a');
    expect(
      (await pickApplianceForPushTap(registry, pushFromCode(token, 'box-c'), async () => token))?.device,
    ).toBe('box-a');
    expect((await pickApplianceForPushTap(registry, 'unknown-code', async () => null))?.device).toBe('box-a');
  });
});
