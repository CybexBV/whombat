import { HOME_BOX } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeBoxEntries, type OwnHomeBox, OwnHomeBoxes } from './boxes';

const ownPhone: OwnHomeBox = {
  box: HOME_BOX.key,
  fingerprint: HOME_BOX.fingerprint,
  name: HOME_BOX.name,
  handle: HOME_BOX.handle,
  address: '10.100.20.40',
  ownLink: false,
  joined: '2026-12-10T19:30:00+01:00',
};

describe('homeBoxEntries', () => {
  it('builds standalone Home box entries from own records with no Whombat carrier', () => {
    const [entry, ...rest] = homeBoxEntries({ own: [ownPhone], app: 'phone' });
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ kind: 'homebox', box: HOME_BOX.key, name: HOME_BOX.name, state: 'ready' });
    expect(entry?.via).toEqual([]);
    expect(entry?.reach).toEqual([
      { route: 'home_network', address: '10.100.20.40', handle: HOME_BOX.handle },
    ]);
  });

  it('tries home network then own Link on phone, and own Link only on web', () => {
    const own = [{ ...ownPhone, ownLink: true, host: 'linden.whombat.app' }];
    const phone = homeBoxEntries({ own, app: 'phone' });
    expect(phone[0]?.reach.map((r) => r.route)).toEqual(['home_network', 'own_link']);
    const web = homeBoxEntries({
      own: [{ ...own[0], address: null } as OwnHomeBox],
      app: 'web',
    });
    expect(web[0]?.reach.map((r) => r.route)).toEqual(['own_link']);
    // Switched on but with no address yet, the own Link has nowhere to open: it isn't tried.
    const noAddress = homeBoxEntries({
      own: [{ ...ownPhone, address: null, ownLink: true }],
      app: 'web',
    });
    expect(noAddress[0]?.reach).toEqual([]);
  });

  it('ignores Whombat links so each Home box works independently', () => {
    const [entry] = homeBoxEntries({
      whombats: [{ device: 'dev_ignored', name: 'Office', online: true, boxes: [] }],
      own: [ownPhone],
      app: 'phone',
    });
    expect(entry?.via).toEqual([]);
    expect(entry?.reach).toEqual([
      { route: 'home_network', address: '10.100.20.40', handle: HOME_BOX.handle },
    ]);
  });
});

describe('OwnHomeBoxes', () => {
  it('keeps each Home box once', () => {
    expect(OwnHomeBoxes.safeParse({ v: 1, boxes: [ownPhone] }).success).toBe(true);
    expect(OwnHomeBoxes.safeParse({ v: 1, boxes: [ownPhone, ownPhone] }).success).toBe(false);
  });

  it('carries optional host and device into own_link reach', () => {
    const withLink: OwnHomeBox = {
      ...ownPhone,
      address: null,
      ownLink: true,
      host: 'linden.whombat.app',
      device: 'wb-home-0001-0002',
    };
    expect(OwnHomeBoxes.safeParse({ v: 1, boxes: [withLink] }).success).toBe(true);
    const [entry] = homeBoxEntries({ own: [withLink], app: 'web' });
    expect(entry?.reach).toEqual([
      { route: 'own_link', host: 'linden.whombat.app', device: 'wb-home-0001-0002' },
    ]);
  });
});
