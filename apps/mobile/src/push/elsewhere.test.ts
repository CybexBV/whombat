import { describe, expect, it } from 'vitest';
import type { ShadeNotification } from '../../modules/whombat-live';
import { sentHere, totalWaiting, waitingElsewhere } from './elsewhere';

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

  it('counts nothing elsewhere while the phone doesn’t know its own address', () => {
    expect(totalWaiting(waitingElsewhere(shade, null))).toBe(0);
    expect(sentHere(n('b', { from: OFFICE }), null)).toBe(true);
  });
});
