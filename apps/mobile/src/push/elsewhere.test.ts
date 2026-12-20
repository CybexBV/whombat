import { type KnownAppliance, pushFromCode } from '@whombat/client/managed';
import { describe, expect, it } from 'vitest';
import type { ShadeNotification } from '../../modules/whombat-live';
import {
  elsewhereCounts,
  homePushCodesOf,
  pickApplianceForPushTap,
  pushNamesOf,
  sentHere,
  totalWaiting,
  waitingElsewhere,
} from './elsewhere';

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

  it('does not open the last Whombat for another sender, a stale token or an ambiguous older tap', async () => {
    const token = 'device-push-token-1';
    const from = pushFromCode(token, 'box-b');
    expect(await pickApplianceForPushTap(registry, null, async () => token)).toBeNull();
    expect(
      await pickApplianceForPushTap(registry, pushFromCode(token, 'box-c'), async () => token),
    ).toBeNull();
    expect(await pickApplianceForPushTap(registry, from, async () => 'new-token')).toBeNull();
    expect(await pickApplianceForPushTap(registry, from, async () => null)).toBeNull();
    expect(
      await pickApplianceForPushTap(registry, from, async () => {
        throw new Error('offline');
      }),
    ).toBeNull();
  });

  it('accepts a legacy unmarked tap only with one enrolled sender and never downgrades a marked tap', async () => {
    const one = { ...registry, list: () => [boxB, boxUnenrolled] };
    expect(await pickApplianceForPushTap(one, undefined, async () => null)).toBe(boxB);
    expect(await pickApplianceForPushTap(one, HERE, async () => 'unknown')).toBeNull();
  });
});

describe('what waits on each box, each app counting its own', () => {
  const address = 'fcm-token-of-this-phone';
  const code = (device: string) => pushFromCode(address, device);
  const senders = [
    { box: 'hbx_linden', device: 'wb-home-linden' },
    { box: 'hbx_cabin', device: 'wb-home-cabin' },
  ];
  const shade = [
    n('a', { from: code('dev_burrow') }),
    n('b', { from: code('dev_office') }),
    n('c', { from: code('wb-home-linden') }),
    n('d', { from: code('wb-home-linden') }),
    n('e', { from: code('wb-home-cabin') }),
  ];

  it('in Whombat counts the other Whombats and never a home’s alert, even one an older home still sends here', () => {
    const counts = elsewhereCounts({ address, shade, whombat: 'dev_burrow', senders, product: 'whombat' });
    expect(counts.of('dev_office')?.count).toBe(1);
    expect(counts.of('dev_burrow')).toBeNull();
    expect(counts.ofHome('hbx_linden')).toBeNull();
    expect(counts.homeDevice('hbx_linden')).toBeNull();
    expect(counts.total).toBe(1);
    expect(counts.homes).toBe(0);
    // A home's pages don't open in Whombat: asking from one changes nothing.
    expect(
      elsewhereCounts({
        address,
        shade,
        whombat: 'dev_burrow',
        home: 'hbx_linden',
        senders,
        product: 'whombat',
      }).total,
    ).toBe(1);
  });

  it('in Whombat Home counts the other homes and never a Whombat’s', () => {
    const counts = elsewhereCounts({
      address,
      shade,
      whombat: null,
      home: 'hbx_linden',
      senders,
      product: 'home',
    });
    expect(counts.ofHome('hbx_cabin')?.count).toBe(1);
    expect(counts.ofHome('hbx_linden')).toBeNull();
    expect(counts.of('dev_office')).toBeNull();
    expect(counts.homeDevice('hbx_cabin')).toBe('wb-home-cabin');
    expect(counts.total).toBe(1);
    expect(counts.homes).toBe(1);
  });

  it('with no home open counts every home’s, for Whombat Home’s icon', () => {
    expect(elsewhereCounts({ address, shade, whombat: null, senders, product: 'home' }).total).toBe(3);
  });

  it('names each box for the phone’s notifications only with more than one box', () => {
    const boxes = [
      { device: 'dev_burrow', name: 'Burrow HQ' },
      { device: 'wb-home-linden', name: 'Linden Lane' },
    ];
    expect(pushNamesOf(address, boxes)).toEqual({
      [code('dev_burrow')]: 'Burrow HQ',
      [code('wb-home-linden')]: 'Linden Lane',
    });
    expect(pushNamesOf(address, boxes.slice(0, 1))).toEqual({});
    expect(pushNamesOf(null, boxes)).toEqual({});
  });

  it('knows which codes are the homes’, with one home too, once the phone knows its address', () => {
    const homes = [{ device: 'wb-home-linden' }, { device: 'wb-home-linden' }];
    expect(homePushCodesOf(address, homes)).toEqual([code('wb-home-linden')]);
    expect(homePushCodesOf(null, homes)).toEqual([]);
  });
});
