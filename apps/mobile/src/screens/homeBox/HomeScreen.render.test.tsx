/**
 * Home on the phone, drawn over the demo world's made-up Home box: Home counts as paired only while a Home box is,
 * Rooms shows its rooms and the quiet line of what Home does, a live value changes what is shown at once, and
 * unpairing takes the place and everything the page showed of the home away. At Home API 1.2 a room's rows carry their
 * controls: a tap sends and shows waiting until the device reports, and while an owner paused control every control is
 * greyed under the pause card (owners get its Settings button, members don't).
 */
import { homeBoxWords, homeSetupWords } from '@whombat/client/home-box';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { homeFill } from '../../data/homeSection';
import { RoleContext, type RoleView } from '../../data/role';
import { demoHomeBox } from '../../fixtures/homeBox';
import { useHomeHere } from '../../managed/useHomeBox';
import { renderOnPhone } from '../../test/render';
import { Text } from '../../theme/Text';
import { HomeRoomScreen } from './HomeRoomScreen';
import { HomeScreen } from './HomeScreen';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
// The move's Home Assistant mark is drawn with react-native-svg, which a test doesn't load.
vi.mock('../../ui/BrandMark', () => ({ BrandMark: () => null }));
// The move's card opens its page through the app's navigation, which a test doesn't load.
vi.mock('../../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));
// The page's frame (its back row, the Places button and the room at the bottom) is every page's; drawn plainly here.
vi.mock('../../ui/headers', async () => {
  const { createElement } = await import('react');
  const { Text: T } = await import('react-native');
  return {
    BackBar: ({ label }: { label: string }) => createElement(T, null, label),
    Screen: ({ children }: { children: ReactNode }) => children,
  };
});
vi.mock('../../ui/places', () => ({ PlacesButton: () => null }));
vi.mock('../../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
// The place states draw the agent's figure, which a test can't load; plain stand-ins with the same words.
vi.mock('../../ui/place', async () => {
  const { createElement, Fragment } = await import('react');
  const { Text: T } = await import('react-native');
  return {
    PlaceState: ({ title, line }: { title: string; line?: string | null }) =>
      createElement(
        Fragment,
        null,
        createElement(T, null, title),
        line ? createElement(T, null, line) : null,
      ),
  };
});
// The test's React Native draws no SVG.
vi.mock('./HomeChart', () => ({
  HomeDayChart: () => null,
  HomeLegend: () => null,
  homeDayOf: () => ({ points: 1, timeTicks: [], now: -1 }),
}));
vi.mock('./TabsFade', () => ({ TabsFade: () => null, TABS_FADE: 22 }));
// A Whombat's own Home asks no other Whombat; the pool of them stays empty here.
vi.mock('../../all/host', () => ({ useAllSnapshots: () => [], useAllWhombats: () => null }));

const W = homeBoxWords('en');
const S = homeSetupWords('en');

/** Whether Home counts as paired, from the same answer the page reads. */
function Paired() {
  return <Text>{`paired:${useHomeHere().shown}`}</Text>;
}

async function draw(tab?: string) {
  const navigation = {
    canGoBack: () => true,
    goBack: vi.fn(),
    navigate: vi.fn(),
    push: vi.fn(),
    setParams: vi.fn(),
  } as unknown as ComponentProps<typeof HomeScreen>['navigation'];
  const screen = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      <HomeScreen
        navigation={navigation}
        route={{ key: 'home', name: 'Home', params: { tab, back: 'Chat' } }}
      />
      <Paired />
    </BurrowProvider>,
    { inner: createFixtureFetch() },
  );
  await screen.settle();
  const paired = () => screen.texts().find((t) => t.startsWith('paired:')) ?? '';
  return { screen, navigation, paired };
}

describe('Home on the phone', () => {
  it('counts as paired only while a Home box is paired', async () => {
    demoHomeBox({ owner: 'Mara' }).reset('waiting');
    const { screen, paired } = await draw();
    expect(paired()).toBe('paired:false');
    expect(screen.texts()).toContain(W.section.notPairedTitle);

    demoHomeBox({ owner: 'Mara' }).reset('paired');
    await screen.unmount();
    const again = await draw();
    expect(again.paired()).toBe('paired:true');
    await again.screen.unmount();
  });

  it('shows the rooms with the quiet line, follows a live value and leaves nothing when unpaired', async () => {
    const demo = demoHomeBox({ owner: 'Mara' });
    demo.reset('paired');
    const { screen, paired } = await draw();
    const texts = () => screen.texts();
    expect(texts()).toContain(W.section.connected);
    expect(texts()).toContain('Kitchen');
    // The made-up Home box speaks 1.2 and switches: the closing line says so.
    expect(texts()).toContain(W.control.switchNote);
    const kitchenOn = homeFill(W.room.lightsOn, { on: 3, of: 4 });
    expect(texts()).toContain(kitchenOn);
    expect(screen.buttons().some((b) => b.label.startsWith('Kitchen,'))).toBe(true);

    // A light goes off at home: the room's card says so at once, without reading the page again.
    demo.box.setValue?.('kitchen-ceiling.on', { kind: 'on', on: false });
    await screen.settle();
    expect(texts()).not.toContain(kitchenOn);
    expect(texts()).toContain(homeFill(W.room.lightsOn, { on: 2, of: 4 }));

    // Unpaired (here from elsewhere): it no longer counts as paired, and the page keeps nothing of the home.
    await demo.api.call('unpair', {});
    await screen.settle();
    expect(paired()).toBe('paired:false');
    expect(texts()).toContain(W.section.notPairedTitle);
    expect(texts()).not.toContain('Kitchen');
    expect(texts()).not.toContain(W.control.switchNote);
    await screen.unmount();
  });

  it('marks the open tab, says Compare’s count, and opens a device from Devices', async () => {
    demoHomeBox({ owner: 'Mara' }).reset('paired');
    const { screen, navigation } = await draw('devices');
    const tabs = screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'tab');
    expect(tabs.map((n) => n.props.accessibilityState?.selected)).toContain(true);
    expect(tabs.find((n) => n.props.accessibilityState?.selected)?.props.accessibilityLabel).toBe(
      W.tabs.devices,
    );
    // Compare's count says what is left to explain today.
    expect(tabs.some((n) => String(n.props.accessibilityLabel).startsWith(`${W.tabs.compare}, `))).toBe(true);
    // Devices lists devices with where they come from; a row opens its device.
    const row = screen.buttons().find((b) => /KNX \d/.test(b.label));
    expect(row).toBeDefined();
    await row?.press();
    expect(navigation.push).toHaveBeenCalledWith(
      'HomeDevice',
      expect.objectContaining({ back: W.section.backToDevices }),
    );
    await screen.unmount();
  });

  it('opens a day gone by for its report and comes back to today; an owner sees Set up Compare and no shadow week', async () => {
    demoHomeBox({ owner: 'Mara' }).reset('paired');
    const { screen, navigation } = await draw('compare');
    const texts = () => screen.texts();
    // The shadow week is gone, words and all.
    expect(texts()).not.toContain('Shadow week');
    expect(texts()).not.toContain('Before it starts');
    const day = screen
      .buttons()
      .find((b) => b.label.includes('Read the report for') && !b.label.includes(', Today'));
    expect(day).toBeDefined();
    await day?.press();
    await screen.settle();
    expect(texts().some((t) => t.startsWith('Report for '))).toBe(true);
    await screen
      .buttons()
      .find((b) => b.label === S.compare.backToToday)
      ?.press();
    await screen.settle();
    expect(texts().some((t) => t.startsWith('Report for '))).toBe(false);
    await screen
      .buttons()
      .find((b) => b.label.startsWith(S.compare.setUp))
      ?.press();
    expect(navigation.push).toHaveBeenCalledWith('HomeMapping', expect.anything());
    await screen.unmount();
  });
});

const MEMBER: RoleView = { role: 'member', access: null, admin: false };

/** The Kitchen, as its owner or a member opens it. */
async function drawKitchen(role?: RoleView) {
  const navigation = {
    canGoBack: () => true,
    goBack: vi.fn(),
    navigate: vi.fn(),
    push: vi.fn(),
  } as unknown as ComponentProps<typeof HomeRoomScreen>['navigation'];
  const page = (
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      <HomeRoomScreen
        navigation={navigation}
        route={{ key: 'room', name: 'HomeRoom', params: { room: 'kitchen' } }}
      />
    </BurrowProvider>
  );
  const screen = await renderOnPhone(
    role ? <RoleContext.Provider value={role}>{page}</RoleContext.Provider> : page,
    {
      inner: createFixtureFetch(),
    },
  );
  // The made-up Home box answers a few turns later, and a light reports back after a moment.
  const until = async (check: () => boolean, ms = 3000) => {
    for (let waited = 0; waited < ms && !check(); waited += 50)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
  };
  await until(() => screen.texts().includes('Kitchen'));
  const switches = () => screen.all('Pressable').filter((n) => n.props.accessibilityRole === 'switch');
  const switchNamed = (name: string) => switches().find((n) => n.props.accessibilityLabel === name);
  const sliders = () => screen.all('View').filter((n) => n.props.accessibilityRole === 'adjustable');
  return { screen, navigation, until, switches, switchNamed, sliders };
}

const disabled = (n: ReactTestInstance | undefined) => n?.props.disabled === true;

describe('Home’s controls on the phone', () => {
  it('shows the Kitchen’s figures while its one room read is pending, then offers the controls', async () => {
    const demo = demoHomeBox({ owner: 'Mara' });
    demo.reset('paired');
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const call = demo.box.call.bind(demo.box);
    const reads = vi.spyOn(demo.box, 'call').mockImplementation(async (input) => {
      if ((input as { call: string }).call === 'room') await pending;
      return call(input);
    });
    const { screen, until, switches, sliders, switchNamed } = await drawKitchen();
    const lights = homeFill(W.room.lightsOn, { on: 3, of: 4 });
    expect(screen.texts()).toEqual(expect.arrayContaining(['Kitchen', 'Ground floor', '21.8°C', lights]));
    expect(screen.texts()).not.toContain(W.section.live);
    expect(switches()).toEqual([]);
    expect(sliders()).toEqual([]);
    expect(screen.buttons()).toEqual([]);
    release();
    await until(() => !!switchNamed('Ceiling'));
    expect(switchNamed('Ceiling')).toBeDefined();
    expect(screen.texts()).toContain(W.section.live);
    expect(reads.mock.calls.filter(([input]) => (input as { call: string }).call === 'room')).toHaveLength(1);
    reads.mockRestore();
    await screen.unmount();
  });

  it('draws a switch for a light and a slider for a blind; a tap sends and waits for the device', async () => {
    const demo = demoHomeBox({ owner: 'Mara' });
    demo.reset('paired');
    const sent = vi.spyOn(demo.box, 'call');
    const { screen, until, switchNamed, sliders } = await drawKitchen();
    const texts = () => screen.texts();
    await until(() => !!switchNamed('Ceiling'));
    expect(texts()).toContain(W.control.switchNote);
    expect(switchNamed('Ceiling')?.props.accessibilityState?.checked).toBe(true);
    expect(sliders().map((n) => n.props.accessibilityLabel)).toEqual(
      expect.arrayContaining([
        homeFill(W.control.brightness, { name: 'Ceiling' }),
        homeFill(W.control.howFarClosed, { name: 'Garden blind' }),
      ]),
    );
    // A blind has its Stop; a thermostat its minus and plus.
    expect(screen.buttons().some((b) => b.label === homeFill(W.control.stop, { name: 'Garden blind' }))).toBe(
      true,
    );
    expect(
      screen.buttons().some((b) => b.label === homeFill(W.control.raise, { what: W.control.setPoint })),
    ).toBe(true);

    // The dining table's light is off: a tap asks for on, shows waiting at once, and the light reports back.
    const table = switchNamed('Dining table');
    expect(table?.props.accessibilityState?.checked).toBe(false);
    await act(async () => {
      table?.props.onPress?.({});
    });
    const control = sent.mock.calls.find(([c]) => (c as { call?: string }).call === 'control')?.[0] as {
      input: { device: string; control: string; value: unknown };
    };
    expect(control.input).toMatchObject({ device: 'kitchen-dining-table', control: 'on', value: true });
    // The query cache tells the screen on its next tick; the light takes longer than that to report back.
    await until(() => texts().includes(W.control.waiting));
    expect(texts()).toContain(W.control.waiting);
    expect(switchNamed('Dining table')?.props.accessibilityState).toMatchObject({
      checked: false,
      busy: true,
    });
    await until(() => switchNamed('Dining table')?.props.accessibilityState?.checked === true);
    expect(switchNamed('Dining table')?.props.accessibilityState).toMatchObject({
      checked: true,
      busy: false,
    });

    // A screen reader moves the blind a step, which sends as a let-go would.
    const blind = sliders().find(
      (n) => n.props.accessibilityLabel === homeFill(W.control.howFarClosed, { name: 'Garden blind' }),
    );
    await act(async () => {
      blind?.props.onAccessibilityAction?.({ nativeEvent: { actionName: 'increment' } });
    });
    expect(
      sent.mock.calls.some(
        ([c]) =>
          (c as { call?: string; input?: { device?: string } }).call === 'control' &&
          (c as { input: { device: string } }).input.device === 'kitchen-blind',
      ),
    ).toBe(true);
    sent.mockRestore();
    await screen.unmount();
  });

  it('while paused, greys every control under the pause card; owners get Settings, members don’t', async () => {
    demoHomeBox({ owner: 'Mara' }).reset('paused');
    const owner = await drawKitchen();
    await owner.until(() => owner.screen.texts().includes(W.control.pausedTitle));
    expect(owner.screen.texts()).toContain(W.control.pausedTitle);
    expect(owner.switches().length).toBeGreaterThan(0);
    expect(owner.switches().every(disabled)).toBe(true);
    expect(owner.switches()[0]?.props.accessibilityHint).toBe(W.control.greyedPaused);
    expect(owner.sliders().every((n) => n.props.accessibilityState?.disabled === true)).toBe(true);
    expect(owner.screen.buttons().some((b) => b.label === W.control.settings)).toBe(false);
    await owner.screen.unmount();

    const member = await drawKitchen(MEMBER);
    await member.until(() => member.screen.texts().includes(W.control.pausedTitle));
    expect(member.screen.texts()).toContain(W.control.pausedTitle);
    expect(member.screen.buttons().some((b) => b.label === W.control.settings)).toBe(false);
    expect(member.switches().every(disabled)).toBe(true);
    await member.screen.unmount();
  });
});
