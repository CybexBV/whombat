/**
 * A home's assistant on the phone: the Whombats its passkey list names show as not connected here, Connect hands over
 * to the website after the person read what happens there, and an owner's choice is the Home box's (Home API 2.47), so
 * what they pick on the website shows here with what it may do. On an older Home box the phone keeps its own word only.
 * Opened right after claiming, Skip goes to the home; Settings has the way in for those Home lets ask. A member is told
 * why they can't ask, with only the way back to the home, and nothing is read or kept for them.
 */
import {
  fillWords,
  homeAppApi,
  homeAssistantPageWords,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homeHandoffWords,
  homePowers,
  homeSessionApi,
  memoryHomeAgentLinkStore,
  memoryOwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp, type FakeHomePerson } from '@whombat/client/home-box-app/fake';
import { homeAgentLinkWords } from '@whombat/client/home-box-app/react';
import { type ControlApi, fingerprintOf, type LinkAccount } from '@whombat/client/managed';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { createElement, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PhoneFrameContext } from '../managed/phoneFrame';
import { renderOnPhone } from '../test/render';
import { HomeAssistantSettingsCard, HomeBoxAssistantPage } from './AssistantPage';
import { PhoneAssistantConnect } from './agentLinks';
import { type HomeDevice, HomeDeviceContext } from './device';
import { type HomeBoxHere, HomeBoxHereProvider } from './here';
import { HomeWebHostProvider } from './questionHost';
import type { HomeWebOpener } from './questionHostWeb';
import { memoryHomeIdentityStore } from './stores';

const links = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('./agentLinks', async (original) => {
  const real = await original<typeof import('./agentLinks')>();
  return { ...real, phoneHomeAgentLinks: () => links.current };
});
const nav = vi.hoisted(() => ({ navigate: vi.fn(), goBack: vi.fn(), canGoBack: () => true }));
vi.mock('../navigation/appNavigation', () => ({ useAppNavigation: () => nav }));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/sheet', async () => {
  const { ScrollView } = await import('react-native');
  return {
    Sheet: ({ visible, children }: { visible: boolean; children?: ReactNode }) => (visible ? children : null),
    SheetScrollView: ScrollView,
    useAfterSheet: () => ({ later: (fn: () => void) => fn(), onDismissed: () => {} }),
  };
});
// The pages' frame (back bar and scrolling) is every settings page's; drawn here as its title, lead and parts alone.
vi.mock('../settings/SettingsPageFrame', async () => {
  const { Text, View } = await import('react-native');
  return {
    SettingsPage: ({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) =>
      createElement(
        View,
        null,
        createElement(Text, null, title),
        lead ? createElement(Text, null, lead) : null,
        children,
      ),
  };
});
// The cards' parts draw icons and dots a test doesn't load; plain stand-ins with the same words and actions.
vi.mock('../managed/ui', async () => {
  const { Pressable, Text, View } = await import('react-native');
  return {
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
    Card: ({ label, children }: { label?: string; children: ReactNode }) =>
      createElement(View, null, label ? createElement(Text, null, label) : null, children),
    Row: ({ title, body, action }: { title: string; body?: string | null; action?: ReactNode }) =>
      createElement(
        View,
        null,
        createElement(Text, null, title),
        body ? createElement(Text, null, body) : null,
        action ?? null,
      ),
    LinkRow: ({
      title,
      body,
      label,
      onPress,
    }: {
      title: string;
      body: string;
      label: string;
      onPress: () => void;
    }) =>
      createElement(
        Pressable,
        { accessibilityRole: 'button', accessibilityLabel: label, onPress },
        createElement(Text, null, title),
        createElement(Text, null, body),
      ),
  };
});

const w = homeAgentLinkWords('en');
const p = homeAssistantPageWords('en');
const OFFICE = `12D3KooW${'Desk'.repeat(11)}`;
const PIN = {
  device: 'dev_office',
  appliance: OFFICE,
  account: 'acc_mara',
  assistant: 'prn_dusty',
  name: 'Office',
  assistantName: 'Dusty',
};

function homeFor(as: FakeHomePerson, minor?: number) {
  const fake = createFakeHomeApp({ as, ...(minor !== undefined && { minor }) });
  const entry = fake.entry();
  const state = fake.connection.state();
  const name = homeBoxName(entry);
  const app = homeAppApi(() => fake.session);
  const here: HomeBoxHere = {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'en'),
    app,
    api: homeSessionApi({
      app,
      status: () => homeBoxStatus(entry, fake.connection.state(), { openedAt: null }),
    }),
    role: as,
    powers: homePowers(as),
    forget: () => {},
  };
  const call = fake.session.call as (
    name: string,
    input: unknown,
  ) => Promise<{ revision: string | null; choice: Record<string, unknown> }>;
  return {
    here,
    /** What this phone keeps for the person. */
    onPhone: () =>
      (links.current as ReturnType<typeof memoryHomeAgentLinkStore>).get({
        home: fake.box,
        person: state.phase === 'open' ? state.you.person : '',
      }),
    /** What the Home box keeps for the person now. */
    held: async () => (await call('assistant.choice', { action: 'read' })).choice,
    /** The person's choice, written on another of their devices over what the Home box holds. */
    setElsewhere: async (choice: unknown) => {
      const { revision } = await call('assistant.choice', { action: 'read' });
      return call('assistant.choice', { action: 'set', revision, choice });
    },
  };
}

function device(box: string): HomeDevice {
  const list = {
    record: { appliances: [OFFICE, box], credentialId: 'cred', revision: 1 },
    places: [],
    homeBoxes: [box],
  } as unknown as PersonalPasskeyList;
  return {
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    appVersion: 'test',
    phoneName: () => 'Phone',
    demo: null,
    passkeys: { platform: {} as never, list: { get: () => list } as never },
  };
}

const browser = vi.fn(async (_url: string) => ({ type: 'cancel' }));
/** The browser: nothing opens unless the person said go. */
const opener: HomeWebOpener = {
  get platform() {
    return Platform.OS === 'ios' ? 'ios' : 'android';
  },
  browser,
  system: vi.fn(),
  watch: () => ({ remove: () => {} }),
};
function Around({
  home,
  dev,
  children,
}: {
  home: ReturnType<typeof homeFor>;
  dev?: HomeDevice;
  children: ReactNode;
}) {
  return (
    <HomeDeviceContext.Provider value={dev ?? device(home.here.box)}>
      <HomeBoxHereProvider value={home.here}>
        <HomeWebHostProvider value={{ origin: 'https://app.whombat.com', opener }}>
          {children}
        </HomeWebHostProvider>
      </HomeBoxHereProvider>
    </HomeDeviceContext.Provider>
  );
}

type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;
const button = (screen: Drawn, label: string | RegExp) => {
  const found = screen
    .buttons()
    .find((b) => (typeof label === 'string' ? b.label === label : label.test(b.label)));
  if (!found) throw new Error(`no button ${label}: ${screen.buttons().map((b) => b.label)}`);
  return found;
};
const shows = (screen: Drawn, text: string) => screen.texts().some((t) => t.includes(text));
/** Lets the Home box answer until `ok` holds. */
async function until(screen: Drawn, ok: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 20; i++) {
    if (await ok()) return;
    await screen.settle();
  }
  throw new Error(`never: ${screen.texts().join(' | ')}`);
}

beforeEach(() => {
  links.current = memoryHomeAgentLinkStore();
  nav.navigate.mockReset();
  browser.mockClear();
});

describe('a home’s assistant on the phone', () => {
  it('selects one account Whombat in the app, retries offline and saves on the Home box', async () => {
    const home = homeFor('owner');
    const dev = device(home.here.box);
    const linkAccount = async () => ({
      boxes: [{ device: PIN.device, kind: 'whombat', peerId: OFFICE, name: 'Office' }],
    });
    const account = {
      email: 'a@example.com',
      control: { linkAccount } as unknown as ControlApi,
      signOut: vi.fn(),
    };
    const connect = vi
      .fn()
      .mockResolvedValueOnce({ kind: 'offline' })
      .mockResolvedValue({ kind: 'ready', pin: PIN });
    const screen = await renderOnPhone(
      <PhoneFrameContext.Provider value={{ account, onSignIn: vi.fn() }}>
        <PhoneAssistantConnect.Provider value={connect}>
          <Around home={home} dev={dev}>
            <HomeBoxAssistantPage />
          </Around>
        </PhoneAssistantConnect.Provider>
      </PhoneFrameContext.Provider>,
    );
    const use = fillWords(w.use, { assistant: 'Office' });
    await until(screen, () => shows(screen, p.now.manual) && shows(screen, use));
    expect(connect).not.toHaveBeenCalled();
    expect(shows(screen, p.phone.connect)).toBe(false);
    await button(screen, use).press();
    await until(screen, () => shows(screen, w.problem.offline));
    expect((await home.held()).kind).toBe('unset');
    await button(screen, use).press();
    expect(connect).toHaveBeenLastCalledWith(
      { app: 'home', only: [OFFICE], integration: [OFFICE] },
      expect.objectContaining({ device: PIN.device }),
      expect.anything(),
    );
    await until(screen, () => shows(screen, 'Dusty on Office'));
    expect(await home.held()).toMatchObject({ kind: 'chosen', pin: PIN, rights: { control: false } });
    expect(browser).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'lists both signed-in Whombats without opening either (saved names: %s)',
    async (saved) => {
      const home = homeFor('owner');
      const dev = device(home.here.box);
      const list = dev.passkeys?.list.get();
      if (!list) throw new Error('need the passkey fixture');
      const second = `12D3KooW${'Barn'.repeat(11)}`;
      list.record.appliances.push(second);
      const names = [
        { appliance: second, name: 'Workshop' },
        { appliance: OFFICE, name: 'Office' },
      ];
      if (saved) list.names = names;
      const refresh = vi.fn(async () => {
        list.names = names;
      });
      const connect = vi.fn().mockResolvedValue({ kind: 'ready', pin: { ...PIN, device: OFFICE } });
      const screen = await renderOnPhone(
        <PhoneFrameContext.Provider
          value={{ account: null, onSignIn: vi.fn(), refreshWhombatNames: refresh }}
        >
          <PhoneAssistantConnect.Provider value={connect}>
            <Around home={home} dev={dev}>
              <HomeBoxAssistantPage />
            </Around>
          </PhoneAssistantConnect.Provider>
        </PhoneFrameContext.Provider>,
      );
      await until(screen, () => shows(screen, p.now.manual));
      expect(refresh).not.toHaveBeenCalled();
      if (!saved) await button(screen, p.phone.refreshNames).press();
      await until(screen, () => shows(screen, 'Use Office') && shows(screen, 'Use Workshop'));
      expect(refresh).toHaveBeenCalledTimes(saved ? 0 : 1);
      expect(shows(screen, p.phone.namesSignIn)).toBe(false);
      expect(shows(screen, p.phone.refreshNames)).toBe(false);
      expect(connect).not.toHaveBeenCalled();
      expect((await home.held()).kind).toBe('unset');
      await button(screen, 'Use Office').press();
      await until(screen, async () => (await home.held()).kind === 'chosen');
      expect(connect).toHaveBeenCalledExactlyOnceWith(
        { app: 'home', only: [OFFICE], integration: [OFFICE] },
        expect.objectContaining({ appliance: OFFICE, name: 'Office', device: null }),
        expect.anything(),
      );
      expect(browser).not.toHaveBeenCalled();
    },
  );

  it('checks a passkey-only Whombat by address and asks before saving its own name', async () => {
    const home = homeFor('owner');
    const dev = device(home.here.box);
    const list = dev.passkeys?.list.get();
    if (!list) throw new Error('need the passkey fixture');
    const second = `12D3KooW${'Barn'.repeat(11)}`;
    list.record.appliances.push(second);
    list.places.push({ appliance: OFFICE, host: 'office.whombat.app' });
    const signIn = vi.fn();
    const connect = vi.fn().mockResolvedValue({ kind: 'ready', pin: { ...PIN, device: OFFICE } });
    const screen = await renderOnPhone(
      <PhoneFrameContext.Provider value={{ account: null, onSignIn: signIn }}>
        <PhoneAssistantConnect.Provider value={connect}>
          <Around home={home} dev={dev}>
            <HomeBoxAssistantPage />
          </Around>
        </PhoneAssistantConnect.Provider>
      </PhoneFrameContext.Provider>,
    );
    await until(screen, () => shows(screen, p.now.manual));
    for (const peer of [OFFICE, second]) expect(shows(screen, fingerprintOf(peer))).toBe(false);
    expect(screen.buttons().some((b) => b.label.startsWith('Use '))).toBe(false);
    expect(connect).not.toHaveBeenCalled();
    await button(screen, /office.whombat.app/).press();
    await until(screen, () => shows(screen, 'Dusty on Office'));
    expect((await home.held()).kind).toBe('unset');
    await button(screen, w.another).press();
    await until(screen, () => !shows(screen, 'Dusty on Office'));
    expect((await home.held()).kind).toBe('unset');
    expect(shows(screen, 'Office')).toBe(true);
    await button(screen, /Office/).press();
    await until(screen, () => shows(screen, 'Dusty on Office'));
    await button(screen, fillWords(w.use, { assistant: 'Office' })).press();
    await until(screen, async () => (await home.held()).kind === 'chosen');
    expect(await home.held()).toMatchObject({ pin: { name: 'Office', appliance: OFFICE } });
    expect(browser).not.toHaveBeenCalled();
    await button(screen, p.phone.namesSignIn).press();
    expect(signIn).toHaveBeenCalledOnce();
  });

  it('does not replace a newer choice while the phone waits for the passkey', async () => {
    const home = homeFor('owner');
    const connect = vi.fn(async () => {
      await home.setElsewhere({ kind: 'off' });
      return { kind: 'ready' as const, pin: { ...PIN, device: OFFICE } };
    });
    const screen = await renderOnPhone(
      <PhoneAssistantConnect.Provider value={connect}>
        <Around home={home}>
          <HomeBoxAssistantPage />
        </Around>
      </PhoneAssistantConnect.Provider>,
    );
    await until(screen, () => shows(screen, p.now.manual));
    await button(screen, /^Check /).press();
    await until(screen, () => shows(screen, 'Dusty on Office'));
    await button(screen, fillWords(w.use, { assistant: 'Office' })).press();
    await until(screen, () => shows(screen, w.problem.changed));
    expect((await home.held()).kind).toBe('off');
    expect(browser).not.toHaveBeenCalled();
  });

  it('on Android lists the signed-in account’s Whombats without a saved passkey and opens the page in one tap', async () => {
    const home = homeFor('owner');
    const dev = { ...device(home.here.box), passkeys: null };
    const linkAccount = vi.fn(
      async () =>
        ({
          boxes: [
            { device: 'dev_home', kind: 'homebox', peerId: home.here.box, name: 'My house' },
            { device: 'dev_office', kind: 'whombat', peerId: OFFICE, name: 'Office' },
            { device: 'dev_studio', kind: 'whombat', peerId: `12D3KooW${'Room'.repeat(11)}`, name: 'Studio' },
          ],
        }) as unknown as LinkAccount,
    );
    linkAccount.mockRejectedValueOnce(new Error('offline'));
    const account = {
      email: 'a@example.com',
      control: { linkAccount } as unknown as ControlApi,
      signOut: vi.fn(),
    };
    const signIn = vi.fn();
    const page = (signedIn: boolean) => (
      <PhoneFrameContext.Provider value={{ account: signedIn ? account : null, onSignIn: signIn }}>
        <Around home={home} dev={dev}>
          <HomeBoxAssistantPage />
        </Around>
      </PhoneFrameContext.Provider>
    );
    const screen = await renderOnPhone(page(true));
    await until(screen, () => shows(screen, fillWords(p.directoryFailed, { look: w.look })));
    expect(shows(screen, w.state.none)).toBe(false);
    await button(screen, w.look).press();
    await until(screen, () => shows(screen, 'Office') && shows(screen, 'Studio'));
    expect(shows(screen, 'My house')).toBe(false);
    expect(screen.texts().filter((t) => t.includes(w.availability.closed))).toHaveLength(2);
    expect(shows(screen, 'app.whombat.com')).toBe(true);
    expect(browser).not.toHaveBeenCalled();
    const url = `https://app.whombat.com/homebox/${home.here.box}/assistant`;
    browser.mockRejectedValueOnce(new Error('no browser'));
    await button(screen, p.phone.connect).press();
    expect(browser).toHaveBeenCalledExactlyOnceWith(url);
    expect(shows(screen, homeHandoffWords('en').failed)).toBe(true);
    expect(shows(screen, url)).toBe(true);
    await button(screen, p.phone.connect).press();
    expect(browser).toHaveBeenCalledTimes(2);
    expect(shows(screen, homeHandoffWords('en').failed)).toBe(false);
    expect((await home.held()).kind).toBe('unset');
    await screen.rerender(page(false));
    expect(shows(screen, 'Office')).toBe(false);
    expect(shows(screen, w.state.none)).toBe(false);
    await button(screen, p.signIn.button).press();
    expect(signIn).toHaveBeenCalledOnce();
  });

  it('on iOS lists the passkey’s Whombat as not connected here and hands Connect to the website', async ({
    onTestFinished,
  }) => {
    const before = Platform.OS;
    Object.assign(Platform, { OS: 'ios' });
    onTestFinished(() => {
      Object.assign(Platform, { OS: before });
    });
    const home = homeFor('owner');
    const screen = await renderOnPhone(
      <Around home={home}>
        <HomeBoxAssistantPage />
      </Around>,
    );
    await until(screen, () => shows(screen, p.now.manual));
    // The Home box itself is never offered: only the one Whombat.
    expect(screen.texts().filter((t) => t.includes(w.availability.closed))).toHaveLength(1);
    // The owner's choice is the Home box's: what they pick on the website shows here too.
    expect(shows(screen, p.phone.kept.home)).toBe(true);
    await button(screen, p.phone.connect).press();
    // The sheet says what happens on the website before anything opens.
    expect(
      shows(
        screen,
        `Your Whombat connects on app.whombat.com. It opens at the assistant page of ${home.here.name}.`,
      ),
    ).toBe(true);
    expect(shows(screen, 'tap Connect and pick your Whombat')).toBe(true);
    expect(browser).not.toHaveBeenCalled();
    await button(screen, homeHandoffWords('en').open).press();
    expect(browser).toHaveBeenCalledExactlyOnceWith(
      `https://app.whombat.com/homebox/${home.here.box}/assistant`,
    );
  });

  it('keeps Off on the Home box, and shows a Whombat picked on the website with what it may do', async () => {
    const home = homeFor('owner');
    const screen = await renderOnPhone(
      <Around home={home}>
        <HomeBoxAssistantPage />
      </Around>,
    );
    await until(screen, () => !button(screen, `${p.ways.choose}: ${p.now.off}`).disabled);
    await button(screen, `${p.ways.choose}: ${p.now.off}`).press();
    await until(screen, async () => (await home.held()).kind === 'off');
    await until(screen, () => shows(screen, w.resolved.off));
    // This phone keeps nothing of its own for it.
    expect(home.onPhone()).toEqual({ kind: 'unset' });

    await home.setElsewhere({
      kind: 'chosen',
      pin: PIN,
      rights: { read: true, suggest: true, control: false },
    });
    await until(screen, () => shows(screen, 'Dusty on Office'));
    expect(shows(screen, p.phone.chosen)).toBe(true);
    expect(shows(screen, `${w.availability.closed} · ${p.inUse}`)).toBe(true);
    const control = () =>
      screen.all('Switch').find((s) => s.props.accessibilityLabel === w.rights.control.title);
    expect(control()?.props.value).toBe(false);
    await screen.settle();
    control()?.props.onValueChange(true);
    await until(screen, async () => ((await home.held()).rights as { control: boolean }).control);
    await until(screen, () => control()?.props.value === true);
  });

  it('keeps the person’s word on the phone where the Home box doesn’t keep it', async () => {
    const home = homeFor('owner', 46);
    const screen = await renderOnPhone(
      <Around home={home}>
        <HomeBoxAssistantPage />
      </Around>,
    );
    await until(screen, () => shows(screen, p.now.manual));
    expect(shows(screen, p.phone.kept.device)).toBe(true);
    await button(screen, `${p.ways.choose}: ${p.now.off}`).press();
    expect(home.onPhone()).toMatchObject({ kind: 'off' });
    await until(screen, () => shows(screen, w.resolved.off));
  });

  it('is the optional step after claiming: Skip goes to the home and isn’t offered again', async () => {
    const home = homeFor('owner');
    const screen = await renderOnPhone(
      <Around home={home}>
        <HomeBoxAssistantPage setup />
      </Around>,
    );
    await until(screen, () => shows(screen, p.now.manual));
    expect(shows(screen, `Add your assistant to ${home.here.name}?`)).toBe(true);
    await button(screen, w.skip).press();
    expect(nav.navigate).toHaveBeenCalledWith(expect.objectContaining({ name: 'HomeBox' }));
    await until(screen, async () => (await home.held()).kind === 'skipped');
    await until(screen, () => shows(screen, `Go to ${home.here.name}`));
    expect(screen.buttons().some((b) => b.label === w.skip)).toBe(false);
  });

  it('waits for the first role before reading the passkey list or offering a choice', async () => {
    const home = homeFor('member');
    home.here.role = null;
    home.here.state = { phase: 'connecting' };
    const dev = device(home.here.box);
    const list = vi.spyOn(dev.passkeys?.list as { get: () => unknown }, 'get');
    const screen = await renderOnPhone(
      <Around home={home} dev={dev}>
        <HomeBoxAssistantPage />
      </Around>,
    );
    await screen.settle();
    expect(list).not.toHaveBeenCalled();
    expect(shows(screen, p.section.whombats)).toBe(false);
    expect(screen.buttons()).toHaveLength(0);
  });

  it('tells a member why they can’t ask, with nothing to pick, connect or allow, and the way back to the home', async () => {
    const home = homeFor('member');
    const dev = device(home.here.box);
    const list = vi.spyOn(dev.passkeys?.list as { get: () => unknown }, 'get');
    const own = vi.spyOn(dev.own, 'list');
    const screen = await renderOnPhone(
      <Around home={home} dev={dev}>
        <HomeBoxAssistantPage setup />
      </Around>,
    );
    await screen.settle();
    expect(shows(screen, w.title)).toBe(true);
    expect(shows(screen, fillWords(p.member.lead, { home: home.here.name }))).toBe(true);
    expect(shows(screen, p.ask.role)).toBe(true);
    expect(shows(screen, p.member.help)).toBe(true);
    // Not even the step after claiming offers a Whombat, Connect, a right or another way.
    for (const gone of [
      p.section.whombats,
      p.section.ways,
      p.section.now,
      p.phone.connect,
      p.phone.note,
      w.availability.closed,
      w.manual,
      p.ways.skip,
    ])
      expect(shows(screen, gone)).toBe(false);
    expect(screen.all('Switch')).toHaveLength(0);
    expect(screen.buttons().map((b) => b.label)).toEqual([`Go to ${home.here.name}`]);
    // Nothing read their passkey list or this phone's homes, and nothing was kept for them.
    expect(list).not.toHaveBeenCalled();
    expect(own).not.toHaveBeenCalled();
    expect(home.onPhone()).toEqual({ kind: 'unset' });
    await button(screen, `Go to ${home.here.name}`).press();
    expect(nav.navigate).toHaveBeenCalledWith(expect.objectContaining({ name: 'HomeBox' }));
  });

  it('shows the way in Settings to those Home lets ask, and the choice there', async () => {
    const owner = homeFor('owner');
    const screen = await renderOnPhone(
      <Around home={owner}>
        <HomeAssistantSettingsCard back="Settings" />
      </Around>,
    );
    await until(screen, () => shows(screen, p.now.manual));
    await owner.setElsewhere({ kind: 'off' });
    await until(screen, () => shows(screen, p.now.off));
    await button(screen, /^Assistant: /).press();
    expect(nav.navigate).toHaveBeenCalledWith('HomeBoxAssistant', { box: owner.here.box, back: 'Settings' });
    await screen.unmount();

    const member = homeFor('member');
    const other = await renderOnPhone(
      <Around home={member}>
        <HomeAssistantSettingsCard back="Settings" />
      </Around>,
    );
    await other.settle();
    expect(other.texts()).not.toContain(p.settings.label);
  });
});
