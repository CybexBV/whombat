import type { HouseTakeoverOffer } from '@whombat/client/house-moving';
import { createElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';

vi.mock('react-native-svg', () => {
  const Svg = (props: Record<string, unknown>) => createElement('Svg', props);
  const Path = (props: Record<string, unknown>) => createElement('Path', props);
  return { default: Svg, Svg, Path };
});

vi.mock('expo-document-picker', () => ({
  getDocumentAsync: vi.fn(),
}));

vi.mock('../../managed/expoFiles', () => ({
  expoFileApi: {},
}));

vi.mock('@react-navigation/native', () => ({
  StackActions: {
    popTo: (name: string, params?: unknown) => ({ type: 'POP_TO', payload: { name, params } }),
  },
  useRoute: () => ({ params: { back: 'Settings' } }),
}));

vi.mock('../../data/BurrowProvider', () => ({
  useBurrowBase: () => ({ slug: 'thuis' }),
}));

vi.mock('../../navigation/hooks', () => ({
  useAppNavigation: () => ({
    canGoBack: () => true,
    goBack: vi.fn(),
    navigate: vi.fn(),
    dispatch: vi.fn(),
  }),
}));

vi.mock('../../ui/screenBottom', () => ({
  useBottomRoom: () => 0,
}));

vi.mock('../../data/toast', () => ({
  showToast: vi.fn(),
}));

import { HouseSetupScreen } from './HouseSetupScreen';
import { HouseTakeoverCard, HouseTakeoverFlow } from './HouseTakeoverScreens';

const BURROW = 'thuis';

let unmount: (() => Promise<void> | void) | null = null;
afterEach(async () => {
  await unmount?.();
  unmount = null;
});

describe('Native-first House setup on the phone', () => {
  it('leads with Whombat integrations and found hubs, runs inline Hue setup, and sends nativeInstanceIds without HA', async () => {
    let setupBody: Record<string, unknown> | null = null;
    const screen = await renderOnPhone(<HouseSetupScreen />, {
      house: 'setup',
      houseNative: 'seeded',
      houseNativeWaitMs: 0,
      onRequest: (url, init) => {
        if (url.endsWith('/house/setup') && typeof init?.body === 'string') {
          setupBody = JSON.parse(init.body) as Record<string, unknown>;
        }
      },
    });
    unmount = screen.unmount;
    await screen.settle();

    const texts = screen.texts();
    expect(texts).toContain('Directly on Whombat');
    expect(texts).toContain('Found on your network');
    expect(texts).toContain('Import from other connections');

    // Catalog import switches start OFF.
    const haSwitch = screen
      .all('Switch')
      .find((s) => s.props.accessibilityLabel === 'Import from Home Assistant · Thuis');
    expect(haSwitch?.props.value).toBe(false);

    // Run inline Hue Bridge setup right from HouseSetupScreen.
    const setUpHue = screen.buttons().find((b) => b.label === 'Set up: Hue Bridge');
    if (!setUpHue) throw new Error('expected Set up: Hue Bridge button');
    await setUpHue.press();
    await screen.settle();

    const continueHost = screen.buttons().find((b) => b.label === 'Continue');
    if (!continueHost) throw new Error('expected Continue button on host step');
    await continueHost.press();
    await screen.settle();

    const continueLink = screen.buttons().find((b) => b.label === 'Continue');
    if (!continueLink) throw new Error('expected Continue button on link step');
    await continueLink.press();
    await screen.settle();
    await screen.settle();

    // Hue rooms show in the preview while HA stays OFF.
    const afterSetupTexts = screen.texts();
    expect(afterSetupTexts).toContain('Woonkamer');
    expect(afterSetupTexts).toContain('Keuken');

    // Submit House setup with only nativeInstanceIds and zero catalog connections.
    const submit = screen.buttons().find((b) => b.label === 'Set up House');
    if (!submit) throw new Error('expected Set up House button');
    await submit.press();
    await screen.settle();

    expect(setupBody).toMatchObject({
      connectionIds: [],
      nativeInstanceIds: expect.arrayContaining(['hin_fx_hue']),
    });
  });

  it('renders native-first setup in Dutch', async () => {
    const screen = await renderOnPhone(<HouseSetupScreen />, {
      house: 'setup',
      houseNative: 'seeded',
      houseNativeWaitMs: 0,
      locale: 'nl',
    });
    unmount = screen.unmount;
    await screen.settle();

    const texts = screen.texts();
    expect(texts).toContain('Direct op Whombat');
    expect(texts).toContain('Importeren uit andere verbindingen');
  });
});

describe('Let Whombat take over card and guided flow on the phone', () => {
  it('shows the calm take-over card for the owner and hides it for members', async () => {
    const picked: HouseTakeoverOffer[] = [];
    const ownerScreen = await renderOnPhone(
      <HouseTakeoverCard burrow={BURROW} onTakeOver={(offer) => picked.push(offer)} />,
      { house: 'seeded', houseNative: 'seeded', houseNativeWaitMs: 0, houseMoving: 'seeded' },
    );
    unmount = ownerScreen.unmount;
    await ownerScreen.settle();
    await ownerScreen.settle();

    const texts = ownerScreen.texts();
    expect(texts).toContain('Let Whombat take over');
    expect(texts.some((t) => /Zigbee/i.test(t))).toBe(false);
    expect(texts.some((t) => /Shelly/i.test(t))).toBe(false);

    const takeOverBtn = ownerScreen.buttons().find((b) => b.label === 'Take over: Hue Bridge');
    const reviewBtn = ownerScreen.buttons().find((b) => b.label === 'Review and move: Hue Bridge');
    if (!takeOverBtn) throw new Error('expected Take over: Hue Bridge button');
    expect(reviewBtn).toBeDefined();

    await takeOverBtn.press();
    expect(picked).toHaveLength(1);
    expect(picked[0]).toMatchObject({ mode: 'setup_and_move', integration: 'hue' });

    await ownerScreen.unmount();
    unmount = null;

    // Members pass burrow={null} and see nothing.
    const memberScreen = await renderOnPhone(
      <HouseTakeoverCard burrow={null} onTakeOver={() => undefined} />,
      { house: 'seeded', houseNative: 'seeded', houseMoving: 'seeded' },
    );
    unmount = memberScreen.unmount;
    await memberScreen.settle();
    expect(memberScreen.texts()).toEqual([]);
  });

  it('guides found Hue bridge setup straight into Move all matched preview on the phone', async () => {
    const prepared: string[] = [];
    const offer: HouseTakeoverOffer = {
      key: 'found:hue:hue-001788fffe0d0e0f',
      mode: 'setup_and_move',
      integration: 'hue',
      title: 'Hue Bridge',
      host: '192.0.2.21',
      found: {
        integration: 'hue',
        key: 'hue-001788fffe0d0e0f',
        name: 'Hue Bridge',
        model: 'BSB002',
        host: '192.0.2.21',
        port: 443,
        alreadySetUp: false,
      },
      instanceId: null,
      nativeSourceId: null,
      haSourceId: 'hsr_ha_thuis',
      haDeviceCount: 1,
      matchedDeviceCount: 0,
    };

    const screen = await renderOnPhone(
      <HouseTakeoverFlow
        burrow={BURROW}
        offer={offer}
        onPrepared={(id) => prepared.push(id)}
        onOpenMove={(id) => prepared.push(id)}
        onClose={() => undefined}
      />,
      { house: 'seeded', houseNative: 'seeded', houseNativeWaitMs: 0, houseMoving: 'seeded' },
    );
    unmount = screen.unmount;
    await screen.settle();

    expect(screen.texts()).toContain('Step 1 of 2 · Connect Hue Bridge');

    const continueStep1 = screen.buttons().find((b) => b.label === 'Continue');
    if (!continueStep1) throw new Error('expected Continue on step 1');
    await continueStep1.press();
    await screen.settle();
    const continueStep2 = screen.buttons().find((b) => b.label === 'Continue');
    if (!continueStep2) throw new Error('expected Continue on link step');
    await continueStep2.press();
    await screen.settle();
    await screen.settle();

    expect(screen.texts()).toContain('Step 2 of 2 · Move matched devices');
    expect(screen.texts()).toContain('Zolder lamp');

    const readyBtn = screen.buttons().find((b) => b.label === 'Get it ready');
    if (!readyBtn) throw new Error('expected Get it ready button');
    await readyBtn.press();
    await screen.settle();
    expect(prepared).toHaveLength(1);
  });

  it('renders the take-over card in Dutch on the phone', async () => {
    const screen = await renderOnPhone(<HouseTakeoverCard burrow={BURROW} onTakeOver={() => undefined} />, {
      house: 'seeded',
      houseNative: 'seeded',
      houseMoving: 'seeded',
      locale: 'nl',
    });
    unmount = screen.unmount;
    await screen.settle();
    await screen.settle();

    expect(screen.texts()).toContain('Laat Whombat het overnemen');
    expect(screen.buttons().some((b) => b.label === 'Overnemen: Hue Bridge')).toBe(true);
  });
});
