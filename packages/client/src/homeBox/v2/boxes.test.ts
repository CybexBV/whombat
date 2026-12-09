import { LinkedBox } from '@whombat/home-api/v2';
import { CALL_EXAMPLES, HOME_BOX, PEOPLE } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeBoxEntries, type OwnHomeBox, OwnHomeBoxes, type WhombatLinks } from './boxes';

const linked = LinkedBox.parse(CALL_EXAMPLES.boxes.output.boxes[0]) as LinkedBox & { state: 'linked' };
const asPerson = (person: (typeof PEOPLE)[keyof typeof PEOPLE], role: 'owner' | 'admin' | 'member') =>
  ({ ...linked, you: { ...person, role } }) satisfies LinkedBox;
const down = (box: LinkedBox): LinkedBox =>
  box.state === 'linked'
    ? { ...box, link: { state: 'unreachable', since: '2026-12-12T13:00:00+01:00' } }
    : box;

const ownPhone: OwnHomeBox = {
  box: HOME_BOX.key,
  fingerprint: HOME_BOX.fingerprint,
  name: HOME_BOX.name,
  handle: HOME_BOX.handle,
  address: '10.100.20.40',
  ownLink: false,
  joined: '2026-12-10T19:30:00+01:00',
};

/** The example world's three people, each with only their own devices. */
const mara: WhombatLinks[] = [
  { device: 'dev_mara', name: 'Okafor house', online: true, boxes: [asPerson(PEOPLE.mara, 'owner')] },
];
const teo: WhombatLinks[] = [
  { device: 'dev_teo_home', name: 'Teo at home', online: true, boxes: [asPerson(PEOPLE.teo, 'member')] },
  { device: 'dev_teo_office', name: 'Office', online: true, boxes: [asPerson(PEOPLE.teo, 'member')] },
];

describe('homeBoxEntries', () => {
  it('lists a Home box once however many of the person’s Whombats link it', () => {
    const [entry, ...rest] = homeBoxEntries({ whombats: teo, own: [], app: 'web' });
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({ kind: 'homebox', box: HOME_BOX.key, name: HOME_BOX.name, state: 'ready' });
    expect(entry?.you).toEqual({ ...PEOPLE.teo, role: 'member' });
    expect(entry?.via.map((v) => v.device)).toEqual(['dev_teo_home', 'dev_teo_office']);
    expect(entry?.reach).toEqual([
      { route: 'whombat', device: 'dev_teo_home' },
      { route: 'whombat', device: 'dev_teo_office' },
    ]);
  });

  it('gives each of the three people the same house, through their own ways only', () => {
    const lists = {
      mara: homeBoxEntries({ whombats: mara, own: [], app: 'web' }),
      teo: homeBoxEntries({ whombats: teo, own: [], app: 'web' }),
      ines: homeBoxEntries({ whombats: [], own: [ownPhone], app: 'phone' }),
    };
    for (const list of Object.values(lists)) expect(list.map((e) => e.box)).toEqual([HOME_BOX.key]);
    expect(lists.mara[0]?.via.map((v) => v.device)).toEqual(['dev_mara']);
    expect(lists.teo[0]?.via.map((v) => v.device)).toEqual(['dev_teo_home', 'dev_teo_office']);
    expect(lists.ines[0]?.via).toEqual([]);
    expect(lists.ines[0]?.reach).toEqual([
      { route: 'home_network', address: '10.100.20.40', handle: HOME_BOX.handle },
    ]);
  });

  it('keeps the house when one of two Whombats goes, and tries only links that are up', () => {
    const officeGone = homeBoxEntries({ whombats: [teo[0] as WhombatLinks], own: [], app: 'web' });
    expect(officeGone[0]?.reach).toEqual([{ route: 'whombat', device: 'dev_teo_home' }]);

    const homeLinkDown = homeBoxEntries({
      whombats: [
        { ...(teo[0] as WhombatLinks), boxes: [down(asPerson(PEOPLE.teo, 'member'))] },
        { ...(teo[1] as WhombatLinks), online: false },
      ],
      own: [],
      app: 'web',
    });
    expect(homeLinkDown[0]?.reach).toEqual([]);
    expect(homeLinkDown[0]?.via.map((v) => [v.link, v.since])).toEqual([
      ['unreachable', '2026-12-12T13:00:00+01:00'],
      ['unknown', null],
    ]);
  });

  it('tries the Home box’s own ways first (the home network on the phone, then its own Link) and a Whombat last', () => {
    const own = [{ ...ownPhone, ownLink: true, host: 'linden.whombat.app' }];
    const phone = homeBoxEntries({ whombats: mara, own, app: 'phone' });
    expect(phone[0]?.reach.map((r) => r.route)).toEqual(['home_network', 'own_link', 'whombat']);
    const web = homeBoxEntries({
      whombats: mara,
      own: [{ ...own[0], address: null } as OwnHomeBox],
      app: 'web',
    });
    expect(web[0]?.reach.map((r) => r.route)).toEqual(['own_link', 'whombat']);
    // Switched on but with no address yet, the own Link has nowhere to open: it isn't tried.
    const noAddress = homeBoxEntries({
      whombats: [],
      own: [{ ...ownPhone, address: null, ownLink: true }],
      app: 'web',
    });
    expect(noAddress[0]?.reach).toEqual([]);
  });

  it('shows a join waiting for the owner’s yes, with nothing to try', () => {
    const waiting = LinkedBox.parse(CALL_EXAMPLES['boxes.add'].output);
    const [entry] = homeBoxEntries({
      whombats: [{ device: 'dev_teo_office', name: 'Office', online: true, boxes: [waiting] }],
      own: [],
      app: 'web',
    });
    expect(entry).toMatchObject({
      state: 'waiting',
      name: null,
      until: '2026-12-10T19:41:00+01:00',
      reach: [],
    });

    const [joined] = homeBoxEntries({
      whombats: [
        { device: 'dev_teo_office', name: 'Office', online: true, boxes: [waiting] },
        teo[0] as WhombatLinks,
      ],
      own: [],
      app: 'web',
    });
    expect(joined).toMatchObject({ state: 'ready', name: HOME_BOX.name, until: null });

    // The latest of two waits, by time: 19:30 UTC is later than 20:00 at +01:00, though it sorts first as text.
    const at = (until: string): LinkedBox => ({ ...waiting, until }) as LinkedBox;
    const [both] = homeBoxEntries({
      whombats: [
        {
          device: 'dev_teo_home',
          name: 'Teo at home',
          online: true,
          boxes: [at('2026-12-10T20:00:00+01:00')],
        },
        { device: 'dev_teo_office', name: 'Office', online: true, boxes: [at('2026-12-10T19:30:00Z')] },
      ],
      own: [],
      app: 'web',
    });
    expect(both?.until).toBe('2026-12-10T19:30:00Z');
  });

  it('reads nothing from a Whombat whose Home boxes aren’t known', () => {
    expect(
      homeBoxEntries({ whombats: [{ ...(mara[0] as WhombatLinks), boxes: null }], own: [], app: 'web' }),
    ).toEqual([]);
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
    const [entry] = homeBoxEntries({ whombats: [], own: [withLink], app: 'web' });
    expect(entry?.reach).toEqual([
      { route: 'own_link', host: 'linden.whombat.app', device: 'wb-home-0001-0002' },
    ]);
  });
});
