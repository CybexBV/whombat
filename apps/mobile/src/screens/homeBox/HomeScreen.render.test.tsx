/**
 * Home on the phone, drawn over the demo world's made-up Home box: the place shows only while a Home box is paired,
 * Rooms shows its rooms and the quiet line that Home only watches, a live value changes what is shown at once, and
 * unpairing takes the place and everything the page showed of the home away.
 */
import { homeBoxWords, homeSetupWords } from '@whombat/client/home-box';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ComponentProps, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../../data/BurrowProvider';
import { FIXTURE_BURROW } from '../../data/config';
import { homeFill } from '../../data/homeSection';
import { sheetPlaces } from '../../data/places';
import { demoHomeBox } from '../../fixtures/homeBox';
import { useHomeHere } from '../../managed/useHomeBox';
import { renderOnPhone } from '../../test/render';
import { Text } from '../../theme/Text';
import { HomeScreen } from './HomeScreen';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));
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

const W = homeBoxWords('en');
const S = homeSetupWords('en');

/** What the Places sheet lists, from the same answer the sheet reads. */
function Places() {
  const home = useHomeHere().shown;
  return <Text>{`places:${sheetPlaces({ servers: false, connections: true, home }).join(',')}`}</Text>;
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
      <Places />
    </BurrowProvider>,
    { inner: createFixtureFetch() },
  );
  await screen.settle();
  const places = () => screen.texts().find((t) => t.startsWith('places:')) ?? '';
  return { screen, navigation, places };
}

describe('Home on the phone', () => {
  it('is a place only while a Home box is paired', async () => {
    demoHomeBox({ owner: 'Mara' }).reset('waiting');
    const { screen, places } = await draw();
    expect(places()).not.toContain('home');
    expect(screen.texts()).toContain(W.section.notPairedTitle);

    demoHomeBox({ owner: 'Mara' }).reset('paired');
    await screen.unmount();
    const again = await draw();
    expect(again.places()).toContain('automations,home,files');
    await again.screen.unmount();
  });

  it('shows the rooms with the quiet line, follows a live value and leaves nothing when unpaired', async () => {
    const demo = demoHomeBox({ owner: 'Mara' });
    demo.reset('paired');
    const { screen, places } = await draw();
    const texts = () => screen.texts();
    expect(texts()).toContain(W.section.connected);
    expect(texts()).toContain('Kitchen');
    expect(texts()).toContain(W.section.shadowNote);
    const kitchenOn = homeFill(W.room.lightsOn, { on: 3, of: 4 });
    expect(texts()).toContain(kitchenOn);
    expect(screen.buttons().some((b) => b.label.startsWith('Kitchen,'))).toBe(true);

    // A light goes off at home: the room's card says so at once, without reading the page again.
    demo.box.setValue?.('kitchen-ceiling.on', { kind: 'on', on: false });
    await screen.settle();
    expect(texts()).not.toContain(kitchenOn);
    expect(texts()).toContain(homeFill(W.room.lightsOn, { on: 2, of: 4 }));

    // Unpaired (here from elsewhere): the place goes, and the page keeps nothing of the home.
    await demo.api.call('unpair', {});
    await screen.settle();
    expect(places()).not.toContain('home');
    expect(texts()).toContain(W.section.notPairedTitle);
    expect(texts()).not.toContain('Kitchen');
    expect(texts()).not.toContain(W.section.shadowNote);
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

  it('opens a day gone by for its report and comes back to today; an owner sees the shadow week and Set up Compare', async () => {
    demoHomeBox({ owner: 'Mara' }).reset('paired');
    const { screen, navigation } = await draw('compare');
    const texts = () => screen.texts();
    expect(texts()).toContain(S.shadow.title);
    expect(texts()).toContain(S.shadow.checkTitle);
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
