/**
 * A Whombat Home on its own, on the phone: Add a Whombat Home finds the Home box on this phone's Wi-Fi (or takes the
 * address its screen shows) and joins it straight, this phone first even beside a Whombat, keeping it on the phone with
 * its home-network address; the owner is offered its own Link right after, and only the owner; the own Link's part
 * shows the code that adds the Home box to the person's account and confirms it there, terms first (or says where to
 * enter it), and says to turn the Link on for updates while nothing else brings them. With passkeys on the phone, the
 * person is offered their passkey right after joining (skippable), and a Home box on the Wi-Fi whose key the phone knows
 * takes the passkey instead of the letters.
 */
import { homeBoxEntries } from '@whombat/client/home-box/v2';
import {
  fillWords,
  homeAppApi,
  homeBoxAppWords,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeSessionApi,
  memoryOwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import {
  type PasskeyPlatform,
  type PersonalPasskeyListStore,
  SUBSCRIPTION_TERMS_VERSION,
  whombatLinkText,
} from '@whombat/client/managed';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { HomeBoxAddPage } from './AddPage';
import { type HomeAccount, HomeAccountContext } from './account';
import { type HomeDevice, HomeDeviceContext } from './device';
import { type HomeWhombat, HomeWhombatsContext } from './entries';
import type { HomeBoxHere } from './here';
import type { HomeJoinDeps } from './joinDeps';
import { OwnLinkOffer, OwnLinkPart } from './OwnLinkPart';
import { memoryHomeIdentityStore } from './stores';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
// The move's Home Assistant mark is drawn with react-native-svg, which a test doesn't load.
vi.mock('../ui/BrandMark', () => ({ BrandMark: () => null }));
// The move's Settings rows share Home's parts, whose empty states draw Dusty; a test doesn't load his pictures.
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
// The Whombat mark is drawn with react-native-svg, which a test doesn't load.
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../navigation/hooks', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));
vi.mock('../settings/SettingsPages', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    SettingsPage: ({ title, children }: { title: string; children: ReactNode }) =>
      createElement(View, null, createElement(Text, null, title), children),
  };
});
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, TextInput } = await import('react-native');
  return {
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
    Field: ({
      label,
      value,
      onChangeText,
    }: {
      label: string;
      value: string;
      onChangeText: (v: string) => void;
    }) => createElement(TextInput, { accessibilityLabel: label, value, onChangeText }),
  };
});
vi.mock('../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));
// The Home box's own session, as the page after a claim holds it: the test's stand-in Home box.
const scope = vi.hoisted(() => ({ here: null as unknown }));
vi.mock('./scope', async () => {
  const { createElement } = await import('react');
  const { HomeBoxHereProvider } = await import('./here');
  return {
    HomeBoxScope: ({ children }: { children: ReactNode }) =>
      scope.here ? createElement(HomeBoxHereProvider, { value: scope.here as HomeBoxHere }, children) : null,
  };
});

const W = homeBoxAppWords('en');
const S = W.standalone.phone;
const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const FINGERPRINT = 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB';

/** A real phone's part of Whombat Home with no Whombat: its own list starts empty, and there is no demo world. */
function noWhombatPhone(): HomeDevice {
  return {
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    appVersion: 'test',
    phoneName: () => 'Phone',
    demo: null,
  };
}

/** A phone with passkeys, whose kept list names `boxes`. */
function passkeyPhone(boxes: string[] = []): HomeDevice {
  const platform = {
    isAvailable: async () => true,
    supportsConditional: async () => false,
    create: vi.fn(),
    get: vi.fn(),
    prf: vi.fn(),
  } as unknown as PasskeyPlatform;
  const list = {
    get: () => (boxes.length > 0 ? { record: { appliances: boxes }, places: [] } : null),
    put: vi.fn(),
    unlinked: () => [],
    clear: () => {},
  } as unknown as PersonalPasskeyListStore;
  return { ...noWhombatPhone(), passkeys: { platform, list } };
}

function directDeps(
  nearby: Awaited<ReturnType<NonNullable<HomeJoinDeps['findNearby']>>>,
  role: 'owner' | 'member' = 'owner',
) {
  const joinDirect = vi.fn<NonNullable<HomeJoinDeps['joinDirect']>>(async () => ({
    ok: true,
    box: BOX as never,
    fingerprint: FINGERPRINT,
    home: 'Linden Lane',
    person: 'hp_noor',
    you: 'Noor',
    role,
    linked: null,
  }));
  const deps: HomeJoinDeps = {
    find: vi.fn(async () => []),
    join: vi.fn(),
    invite: vi.fn(),
    inviteDirect: vi.fn(),
    findNearby: vi.fn(async () => nearby),
    joinDirect,
  };
  return { deps, joinDirect };
}

async function typeLetters(screen: Awaited<ReturnType<typeof renderOnPhone>>) {
  const letters = screen.all('TextInput').find((n) => n.props.accessibilityLabel === W.join.letters);
  if (!letters) throw new Error('no letters field');
  await act(async () => {
    letters.props.onChangeText('kxqmtr');
  });
}

async function pressLabel(screen: Awaited<ReturnType<typeof renderOnPhone>>, label: string) {
  const button = screen.buttons().find((b) => b.label === label);
  if (!button) throw new Error(`no button ${label}`);
  await button.press();
  await screen.settle();
}

describe('adding a Whombat Home with no Whombat', () => {
  it('finds it on this phone’s Wi-Fi, joins it straight and keeps it with its home-network address', async () => {
    scope.here = hereWithLink({ on: false, state: 'off', since: null });
    const device = noWhombatPhone();
    const { deps, joinDirect } = directDeps({
      ok: true,
      boxes: [{ box: 'nhzrp4zb', address: '192.168.1.40', since: '', claimed: false }],
    });
    const opened: string[] = [];
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        <HomeBoxAddPage deps={deps} defaultName="Noor" onOpen={(box) => opened.push(box)} />
      </HomeDeviceContext.Provider>,
    );
    await screen.settle();
    expect(screen.texts()).not.toContain(W.join.needsWhombat);
    expect(screen.texts()).toContain(fillWords(W.join.boxAt, { address: '192.168.1.40' }));
    expect(screen.texts()).toContain(S.note);
    await typeLetters(screen);
    await screen
      .buttons()
      .find((b) => b.label === W.join.submit)
      ?.press();
    await screen.settle();

    expect(joinDirect).toHaveBeenCalledWith(
      expect.objectContaining({ address: '192.168.1.40', letters: 'KXQMTR', name: 'Noor' }),
    );
    expect(deps.join).not.toHaveBeenCalled();
    expect(device.own.list()).toEqual([
      expect.objectContaining({ box: BOX, address: '192.168.1.40', handle: 'nhzrp4zb', ownLink: false }),
    ]);
    // The phone reaches it on the home network from now on.
    expect(homeBoxEntries({ whombats: [], own: device.own.list(), app: 'phone' })[0]?.reach).toEqual([
      { route: 'home_network', address: '192.168.1.40', handle: 'nhzrp4zb' },
    ]);
    expect(screen.texts()).toContain(fillWords(W.join.claimed, { home: 'Linden Lane' }));
    // The owner is asked about its own Link first; “Not now” leads on to it.
    expect(screen.texts()).toContain(S.offerTitle);
    await pressLabel(screen, S.offerLater);
    expect(screen.texts()).not.toContain(S.offerTitle);
    await pressLabel(screen, fillWords(W.join.open, { home: 'Linden Lane' }));
    expect(opened).toEqual([BOX]);
  });

  it('takes the address on the Home box’s screen when the phone may not look, and only one on the home network', async () => {
    const device = noWhombatPhone();
    const { deps, joinDirect } = directDeps({ ok: false, reason: 'denied' });
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        <HomeBoxAddPage deps={deps} defaultName="Noor" onOpen={() => {}} />
      </HomeDeviceContext.Provider>,
    );
    await screen.settle();
    expect(screen.texts()).toContain(S.denied);
    const address = () => screen.all('TextInput').find((n) => n.props.accessibilityLabel === S.address);
    const use = () => screen.buttons().find((b) => b.label === S.useAddress);

    await act(async () => {
      address()?.props.onChangeText('203.0.113.9');
    });
    await use()?.press();
    expect(screen.texts()).toContain(S.addressBad);
    expect(screen.texts()).not.toContain(fillWords(W.join.boxAt, { address: '203.0.113.9' }));

    await act(async () => {
      address()?.props.onChangeText('192.168.1.40');
    });
    await use()?.press();
    expect(screen.texts()).toContain(fillWords(W.join.boxAt, { address: '192.168.1.40' }));
    await typeLetters(screen);
    await screen
      .buttons()
      .find((b) => b.label === W.join.submit)
      ?.press();
    await screen.settle();
    expect(joinDirect).toHaveBeenCalledWith(expect.objectContaining({ address: '192.168.1.40' }));
    // Its handle comes from its key: the phone never heard it announce one.
    expect(device.own.list()[0]).toMatchObject({ address: '192.168.1.40', handle: 'nhzrp4zb' });
  });

  it('looks with this phone first beside the person’s Whombat, which stays a choice', async () => {
    const whombat: HomeWhombat = {
      device: 'dev_home',
      name: 'Home Whombat',
      session: null,
      peerId: null,
      owner: true,
      speaks: true,
      online: true,
      boxes: [],
    };
    const { deps } = directDeps({ ok: true, boxes: [] });
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={noWhombatPhone()}>
        <HomeWhombatsContext.Provider
          value={{ whombats: [whombat], current: null, sessionOf: () => null, refresh: () => {} }}
        >
          <HomeBoxAddPage deps={deps} onOpen={() => {}} />
        </HomeWhombatsContext.Provider>
      </HomeDeviceContext.Provider>,
    );
    await screen.settle();
    const ways = () => screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'radio');
    expect(ways().map((n) => [n.props.accessibilityLabel, n.props.accessibilityState.checked])).toEqual([
      [`${S.thisPhone}. ${S.thisPhoneLine}`, true],
      ['Home Whombat', false],
    ]);
    expect(deps.findNearby).toHaveBeenCalled();
    expect(deps.find).not.toHaveBeenCalled();
    await act(async () => {
      ways()[1]?.props.onPress?.({});
    });
    await screen.settle();
    expect(deps.find).toHaveBeenCalledWith(expect.objectContaining({ device: 'dev_home' }));
    await screen.unmount();
  });

  it('doesn’t offer the own Link to someone who joined as a member', async () => {
    scope.here = hereWithLink({ on: false, state: 'off', since: null });
    const { deps } = directDeps(
      { ok: true, boxes: [{ box: 'nhzrp4zb', address: '192.168.1.40', since: '', claimed: true }] },
      'member',
    );
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={noWhombatPhone()}>
        <HomeBoxAddPage deps={deps} defaultName="Sam" onOpen={() => {}} />
      </HomeDeviceContext.Provider>,
    );
    await screen.settle();
    await typeLetters(screen);
    await pressLabel(screen, W.join.submit);
    expect(screen.texts()).not.toContain(S.offerTitle);
    expect(screen.buttons().some((b) => b.label === fillWords(W.join.open, { home: 'Linden Lane' }))).toBe(
      true,
    );
    await screen.unmount();
  });

  it('offers the person’s passkey right after joining, before the own Link, and skips it on “Not now”', async () => {
    scope.here = hereWithLink({ on: false, state: 'off', since: null });
    const { deps } = directDeps({
      ok: true,
      boxes: [{ box: 'nhzrp4zb', address: '192.168.1.40', since: '', claimed: false }],
    });
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={passkeyPhone()}>
        <HomeBoxAddPage deps={deps} defaultName="Noor" onOpen={() => {}} />
      </HomeDeviceContext.Provider>,
    );
    await screen.settle();
    await typeLetters(screen);
    await pressLabel(screen, W.join.submit);
    expect(screen.texts()).toContain(W.passkey.offerTitle);
    expect(screen.buttons().some((b) => b.label === W.passkey.use)).toBe(true);
    // Nothing else asks yet, and it doesn't open before the person answers.
    expect(screen.texts()).not.toContain(S.offerTitle);
    expect(screen.buttons().some((b) => b.label === fillWords(W.join.open, { home: 'Linden Lane' }))).toBe(
      false,
    );
    await pressLabel(screen, W.passkey.later);
    expect(screen.texts()).not.toContain(W.passkey.offerTitle);
    expect(screen.texts()).toContain(S.offerTitle);
    await screen.unmount();
  });

  it('lets the passkey in at a Home box on the Wi-Fi whose key the phone knows, and keeps its address', async () => {
    const device = passkeyPhone([BOX]);
    const { deps, joinDirect } = directDeps({
      ok: true,
      boxes: [{ box: 'nhzrp4zb', address: '192.168.1.40', since: '', claimed: true }],
    });
    const signInNearby = vi.fn<NonNullable<HomeJoinDeps['signInNearby']>>(async () => ({
      ok: true,
      name: 'Linden Lane',
    }));
    const opened: string[] = [];
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={device}>
        <HomeBoxAddPage deps={{ ...deps, signInNearby }} onOpen={(box) => opened.push(box)} />
      </HomeDeviceContext.Provider>,
    );
    await screen.settle();
    await pressLabel(screen, W.passkey.signIn);
    expect(signInNearby).toHaveBeenCalledWith({ box: BOX, address: '192.168.1.40', handle: 'nhzrp4zb' });
    expect(joinDirect).not.toHaveBeenCalled();
    expect(device.own.list()).toEqual([
      expect.objectContaining({ box: BOX, name: 'Linden Lane', address: '192.168.1.40', handle: 'nhzrp4zb' }),
    ]);
    expect(opened).toEqual([BOX]);
    await screen.unmount();
  });

  it('offers no passkey at a Home box on the Wi-Fi whose key the phone doesn’t know', async () => {
    const { deps } = directDeps({
      ok: true,
      boxes: [{ box: 'qqqqqqqq', address: '192.168.1.41', since: '', claimed: true }],
    });
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={passkeyPhone([BOX])}>
        <HomeBoxAddPage deps={{ ...deps, signInNearby: vi.fn() }} onOpen={() => {}} />
      </HomeDeviceContext.Provider>,
    );
    await screen.settle();
    expect(screen.buttons().some((b) => b.label === W.passkey.signIn)).toBe(false);
    await screen.unmount();
  });

  it('says so when nothing shows letters on this Wi-Fi', async () => {
    const { deps } = directDeps({ ok: true, boxes: [] });
    const screen = await renderOnPhone(
      <HomeDeviceContext.Provider value={noWhombatPhone()}>
        <HomeBoxAddPage deps={deps} onOpen={() => {}} />
      </HomeDeviceContext.Provider>,
    );
    await screen.settle();
    expect(screen.texts()).toContain(S.none);
    expect(screen.buttons().some((b) => b.label === S.typeAddress)).toBe(true);
  });
});

/** The owner on a Home box no Whombat carries, whose own Link reads as given. */
function hereWithLink(link: unknown, carried = false): HomeBoxHere {
  const fake = createFakeHomeApp({ as: 'owner', via: { device: 'home-whombat', name: 'Home Whombat' } });
  const base = homeAppApi(() => fake.session);
  const entry = { ...fake.entry(), via: carried ? fake.entry().via : [] };
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const app = {
    call: ((call: string, input: unknown) =>
      call === 'ownLink'
        ? Promise.resolve(link)
        : base.call(call as never, input as never)) as typeof base.call,
  };
  return {
    box: fake.box,
    entry,
    linked: null,
    name,
    connection: fake.connection,
    state,
    view: homeConnectionView(
      state,
      { home: name, viaName: () => null, hadOpen: true, ways: 1, app: 'phone' },
      'en',
    ),
    app,
    api: homeSessionApi({ app, status: () => homeBoxStatus(entry, state, { openedAt: null }) }),
    role: 'owner',
    powers: homePowers('owner'),
    viaName: () => null,
    forget: () => {},
  };
}

const PENDING = {
  code: 'KXQM-TRVW',
  url: 'https://app.whombat.com/link',
  expiresAt: '2026-12-09T20:00:00+01:00',
};

describe('the own Link’s account code', () => {
  it('shows the code and adds it to the person’s account once they agree to the terms', async () => {
    const lookup = vi.fn<HomeAccount['lookup']>(async (code) => ({
      code,
      name: 'Linden Lane',
      expiresAt: 1_790_000_000,
      linked: false,
      trial: true,
      termsVersion: SUBSCRIPTION_TERMS_VERSION,
    }));
    const confirm = vi.fn<HomeAccount['confirm']>(async () => ({}));
    const here = hereWithLink({ on: true, state: 'connecting', since: null, pending: PENDING });
    const screen = await renderOnPhone(
      <HomeAccountContext.Provider value={{ lookup, confirm }}>
        <OwnLinkPart here={here} offerLink />
      </HomeAccountContext.Provider>,
    );
    await screen.settle();
    expect(screen.texts()).toContain('KXQM-TRVW');
    expect(screen.texts()).toContain(S.trial);
    expect(lookup).toHaveBeenCalledWith('KXQM-TRVW');
    const add = () => screen.buttons().find((b) => b.label === S.addToAccount);
    expect(add()?.disabled).toBe(true);

    const T = whombatLinkText('en');
    const terms = screen.all('Pressable').find((n) => n.props.accessibilityRole === 'checkbox');
    expect(terms?.props.accessibilityLabel).toContain(T.termsLink);
    await act(async () => {
      terms?.props.onPress?.({});
    });
    await add()?.press();
    await screen.settle();
    expect(confirm).toHaveBeenCalledWith('KXQM-TRVW', { version: SUBSCRIPTION_TERMS_VERSION });
    expect(screen.texts()).toContain(S.added);
    await screen.unmount();
  });

  it('shows the code without a way to sign up on the iPhone', async () => {
    const lookup = vi.fn<HomeAccount['lookup']>();
    const here = hereWithLink({ on: true, state: 'connecting', since: null, pending: PENDING });
    const screen = await renderOnPhone(
      <HomeAccountContext.Provider value={{ lookup, confirm: vi.fn() }}>
        <OwnLinkPart here={here} offerLink={false} />
      </HomeAccountContext.Provider>,
    );
    await screen.settle();
    expect(screen.texts()).toContain('KXQM-TRVW');
    expect(screen.buttons().some((b) => b.label === S.addToAccount)).toBe(false);
    expect(lookup).not.toHaveBeenCalled();
    await screen.unmount();
  });

  it('says to turn the Link on for updates while it’s off and no Whombat carries the Home box', async () => {
    const off = { on: false, state: 'off', since: null };
    const alone = await renderOnPhone(<OwnLinkPart here={hereWithLink(off)} offerLink />);
    await alone.settle();
    expect(alone.texts()).toContain(S.getUpdates);
    await alone.unmount();

    const carried = await renderOnPhone(<OwnLinkPart here={hereWithLink(off, true)} offerLink />);
    await carried.settle();
    expect(carried.texts()).not.toContain(S.getUpdates);
    await carried.unmount();
  });
});

/** The owner on a Home box whose own Link is off until `ownLink.set` turns it on, with the code after. */
function hereSwitchable() {
  let link: unknown = { on: false, state: 'off', since: null };
  const set = vi.fn();
  const here = hereWithLink(null);
  const base = here.app.call;
  const app = {
    call: ((call: string, input: unknown) => {
      if (call === 'ownLink') return Promise.resolve(link);
      if (call === 'ownLink.set') {
        set(input);
        link = { on: true, state: 'connecting', since: null, pending: PENDING };
        return Promise.resolve(link);
      }
      return base(call as never, input as never);
    }) as typeof base,
  };
  return { here: { ...here, app }, set };
}

describe('the own Link offered right after a claim', () => {
  it('turns it on over the Home box’s session and shows the code, with Add to my account on Android', async () => {
    const lookup = vi.fn<HomeAccount['lookup']>(async (code) => ({
      code,
      name: 'Linden Lane',
      expiresAt: 1_790_000_000,
      linked: false,
      trial: false,
    }));
    const { here, set } = hereSwitchable();
    const answered: boolean[] = [];
    const screen = await renderOnPhone(
      <HomeAccountContext.Provider value={{ lookup, confirm: vi.fn() }}>
        <OwnLinkOffer here={here} offerLink onAnswered={(on) => answered.push(on)} />
      </HomeAccountContext.Provider>,
    );
    await screen.settle();
    expect(screen.texts()).toContain(fillWords(S.offerLine, { home: here.name }));
    await pressLabel(screen, S.offerOn);
    await screen.settle();
    expect(set).toHaveBeenCalledWith({ on: true });
    expect(answered).toEqual([true]);
    expect(screen.texts()).toContain('KXQM-TRVW');
    expect(screen.buttons().some((b) => b.label === S.addToAccount)).toBe(true);
    expect(screen.texts()).not.toContain(S.pendingWhere);
    await screen.unmount();
  });

  it('shows the code and where to enter it on the iPhone, which never sells Link', async () => {
    const { here } = hereSwitchable();
    const screen = await renderOnPhone(
      <HomeAccountContext.Provider value={{ lookup: vi.fn(), confirm: vi.fn() }}>
        <OwnLinkOffer here={here} offerLink={false} onAnswered={() => {}} />
      </HomeAccountContext.Provider>,
    );
    await screen.settle();
    await pressLabel(screen, S.offerOn);
    await screen.settle();
    expect(screen.texts()).toContain('KXQM-TRVW');
    expect(screen.texts()).toContain(S.pendingWhere);
    expect(screen.buttons().some((b) => b.label === S.addToAccount)).toBe(false);
    await screen.unmount();
  });

  it('leaves it off on “Not now”', async () => {
    const { here, set } = hereSwitchable();
    const answered: boolean[] = [];
    const screen = await renderOnPhone(
      <OwnLinkOffer here={here} offerLink onAnswered={(on) => answered.push(on)} />,
    );
    await screen.settle();
    await pressLabel(screen, S.offerLater);
    expect(answered).toEqual([false]);
    expect(set).not.toHaveBeenCalled();
    await screen.unmount();
  });
});
