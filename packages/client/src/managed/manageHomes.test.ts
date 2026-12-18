import { HOME_BOX } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import type { OwnHomeBox } from '../homeBox/v2/boxes';
import { homeBoxHandleOf } from '../homeBoxApp/ownLink';
import type { LinkAccount } from './control';
import { manageHomeActions, manageHomeLine, manageHomes } from './manageHomes';

const now = 1_790_000_000_000;
const s = now / 1000;
const ownHome = (patch: Partial<OwnHomeBox> = {}): OwnHomeBox => ({
  box: HOME_BOX.key,
  fingerprint: HOME_BOX.fingerprint,
  name: 'Linden Lane',
  handle: homeBoxHandleOf(HOME_BOX.fingerprint),
  address: null,
  ownLink: true,
  host: 'linden.whombat.app',
  device: 'wb-home',
  joined: new Date(now).toISOString(),
  ...patch,
});
const linked = (patch: Partial<LinkAccount['boxes'][number]> = {}): LinkAccount['boxes'][number] => ({
  device: 'wb-home',
  name: 'Home',
  state: 'on',
  since: s - 86_400,
  graceEndsAt: null,
  label: 'linden',
  host: 'linden.whombat.app',
  lastSeenAt: s - 7200,
  kind: 'homebox',
  ...patch,
});
const whombat = linked({ device: 'wb-work', name: 'Work', kind: 'whombat', host: 'work.whombat.app' });

describe('Your homes', () => {
  it('lists each home once: the Link’s and this device’s own record together, then the device-only ones', () => {
    const other = ownHome({ box: '12D3KooWOther', name: 'Cabin', device: null, host: null });
    const homes = manageHomes({
      account: { boxes: [whombat, linked()] },
      own: [ownHome(), other],
      now,
      locale: 'en',
    });
    expect(homes.map((h) => [h.id, h.box, h.name, h.link?.device ?? null])).toEqual([
      [HOME_BOX.key, HOME_BOX.key, 'Linden Lane', 'wb-home'],
      ['12D3KooWOther', '12D3KooWOther', 'Cabin', null],
    ]);
    // Matched by its address when this device doesn't know its device id yet.
    const byHost = manageHomes({ account: { boxes: [linked()] }, own: [ownHome({ device: null })], now });
    expect(byHost).toHaveLength(1);
    expect(byHost[0]?.kept?.box).toBe(HOME_BOX.key);
  });

  it('a home only the Link lists: Open unlocks or claims it, Remove takes it out, nothing to forget', () => {
    const [home] = manageHomes({ account: { boxes: [linked()] }, own: [], now });
    expect(home).toMatchObject({ id: 'wb-home', box: null, kept: null, name: 'Home' });
    const actions = manageHomeActions(home as never, { app: 'web' });
    expect(actions.open?.kind).toBe('unlock');
    expect(actions).toMatchObject({ settings: false, rename: false, forget: false, remove: true });
    const claim = 'https://linden.whombat.app/c/ABCDEF';
    const [unclaimed] = manageHomes({ account: { boxes: [linked({ claimUrl: claim })] }, own: [], now });
    expect(manageHomeActions(unclaimed as never, { app: 'web' }).open).toEqual({
      kind: 'claim',
      device: 'wb-home',
      claimUrl: claim,
    });
    const [withPeer] = manageHomes({
      account: { boxes: [linked({ claimUrl: claim, peerId: HOME_BOX.key })] },
      own: [],
      now,
    });
    expect(manageHomeActions(withPeer as never, { app: 'web' }).open).toEqual({
      kind: 'claim',
      device: 'wb-home',
      claimUrl: claim,
      peerId: HOME_BOX.key,
    });
  });

  it('a home this device keeps: Open and Settings, Forget here, Remove only while the Link lists it', () => {
    const [both] = manageHomes({ account: { boxes: [linked()] }, own: [ownHome()], now });
    expect(manageHomeActions(both as never, { app: 'web' })).toEqual({
      open: { kind: 'home', box: HOME_BOX.key },
      settings: true,
      rename: false,
      forget: true,
      remove: true,
    });
    const [mine] = manageHomes({ account: null, own: [ownHome({ device: null })], now });
    expect(manageHomeActions(mine as never, { app: 'web' })).toMatchObject({ forget: true, remove: false });
  });

  it('rename for its owners and admins, while the page’s session to it answers', () => {
    const [home] = manageHomes({ account: null, own: [ownHome()], now });
    const of = (seen: 'open' | 'away', role: 'owner' | 'admin' | 'member') =>
      manageHomeActions(home as never, { app: 'web', seen, role }).rename;
    expect([of('open', 'owner'), of('open', 'admin'), of('open', 'member'), of('away', 'owner')]).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it('a home with its own Link off: the browser can’t open it, the phone can on its home network', () => {
    const off = ownHome({ ownLink: false, host: null, device: null });
    const [web] = manageHomes({ account: null, own: [off], now });
    expect(manageHomeActions(web as never, { app: 'web' }).open).toBeNull();
    const atHome = ownHome({ ownLink: false, address: '10.100.0.40', host: null, device: null });
    const [phone] = manageHomes({ account: null, own: [atHome], now });
    expect(manageHomeActions(phone as never, { app: 'phone' }).open).toEqual({
      kind: 'home',
      box: HOME_BOX.key,
    });
  });
});

describe('a home’s line says what was just seen', () => {
  const [kept] = manageHomes({ account: { boxes: [linked()] }, own: [ownHome()], now });
  const home = kept as NonNullable<typeof kept>;
  const line = (seen: Parameters<typeof manageHomeLine>[1], app: 'web' | 'phone' = 'web', h = home) =>
    manageHomeLine(h, seen, { app, now, locale: 'en' });

  it('“Online” only while the session answers; never from a stored address', () => {
    expect(line('open')).toEqual({ tone: 'ok', text: 'Online' });
    expect(line('away').tone).toBe('mut');
    expect(line('away').text).toMatch(/^Can’t reach it · last seen /);
    // Still trying the first time: nothing yet.
    expect(line('trying')).toEqual({ tone: 'mut', text: null });
    const [noLink] = manageHomes({ account: null, own: [ownHome()], now });
    expect(line('away', 'web', noLink as never).text).toBe('Can’t reach it now');
  });

  it('its own Link off: only on the home network, and on the web “Open it on your phone”', () => {
    const [off] = manageHomes({ account: null, own: [ownHome({ ownLink: false })], now });
    expect(line('away', 'web', off as never).text).toBe('Only on your home network · Open it on your phone');
    expect(line('away', 'phone', off as never).text).toBe('Only on your home network');
    expect(line('open', 'phone', off as never).text).toBe('Online');
  });

  it('a home this device doesn’t keep says what its Link says', () => {
    const [listed] = manageHomes({ account: { boxes: [linked({ state: 'ended' })] }, own: [], now });
    expect(line(undefined, 'web', listed as never).tone).toBe('bad');
  });
});
