/**
 * Finding devices on the phone, as a screen reader and a thumb get it, over the made-up home's discovery: every row's
 * buttons name the device they are for, a group's count is said as a count, the switches are named, the
 * maker and generation are labelled groups of choices at the phone's 48, and what the look and a test found is said.
 * Words come from the catalog, so these check facts (labels, roles, sizes, what was said), not sentences.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { formatHomeMaker } from '@whombat/client/home-box';
import {
  connectorDirectoryWords,
  homeAppApi,
  homeDiscoveryWords,
  homePowers,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import {
  makeHomeBoxQueryClient,
  useConnectorDirectory,
  useHomeTeaching,
} from '@whombat/client/home-box-app/react';
import { AccessibilityInfo, Platform } from 'react-native';
import { act, type ReactTestInstance } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { renderOnPhone } from '../../test/render';
import { HomeDiscoverySheet } from './HomeDiscoverySheet';

const nav = vi.hoisted(() => ({ dispatch: vi.fn(), navigate: vi.fn() }));
vi.mock('../../navigation/appNavigation', () => ({ useAppNavigation: () => nav }));
vi.mock('@react-navigation/native', () => ({
  StackActions: { push: (name: string, params: unknown) => ({ name, params }) },
}));
vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));

const os = Platform.OS;
afterEach(() => {
  (Platform as { OS: string }).OS = os;
  vi.restoreAllMocks();
});

type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;

function hereOf(): HomeBoxHere {
  const fake = createFakeHomeApp({ as: 'owner' });
  const state = fake.connection.state();
  return {
    box: fake.box,
    name: 'Linden Lane',
    role: 'owner',
    powers: homePowers('owner'),
    version: state.phase === 'open' ? state.api : null,
    app: homeAppApi(() => fake.session),
    connection: fake.connection,
    state,
  } as unknown as HomeBoxHere;
}

function Advanced({ here, locale }: { here: HomeBoxHere; locale: string }) {
  const d = useConnectorDirectory(here, locale);
  const teaching = useHomeTeaching(here.app, here.state, locale, true);
  if (d.access !== 'ready') return null;
  return (
    <HomeDiscoverySheet
      visible
      onClose={() => {}}
      here={here}
      o={{ locale }}
      teaching={teaching}
      directory={{ d, w: connectorDirectoryWords(locale), choose: vi.fn() }}
    />
  );
}

async function draw(locale = 'en', here = hereOf()) {
  const screen = await renderOnPhone(
    <QueryClientProvider client={makeHomeBoxQueryClient()}>
      <Advanced here={here} locale={locale} />
    </QueryClientProvider>,
    { locale },
  );
  await until(screen, () => checkboxes(screen).length > 0);
  return screen;
}

async function until(screen: Drawn, check: () => boolean, ms = 4000) {
  for (let waited = 0; waited < ms && !check(); waited += 25) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
    await screen.settle();
  }
  if (!check()) throw new Error('still waiting for discovery controls');
}

const pressables = (screen: Drawn) => screen.all('Pressable');
const checkboxes = (screen: Drawn) =>
  pressables(screen).filter((n) => n.props.accessibilityRole === 'checkbox');
const labelOf = (n: ReactTestInstance) => String(n.props.accessibilityLabel ?? '');

/** A pressable's own style, through the press feedback's style function. */
function styleOf(node: ReactTestInstance): Record<string, unknown> {
  const raw =
    typeof node.props.style === 'function' ? node.props.style({ pressed: false }) : node.props.style;
  const flat = (s: unknown): Record<string, unknown> =>
    Array.isArray(s)
      ? Object.assign({}, ...s.map(flat))
      : s && typeof s === 'object'
        ? (s as Record<string, unknown>)
        : {};
  return flat(raw);
}

async function press(node: ReactTestInstance | undefined, screen: Drawn) {
  if (!node) throw new Error('missing discovery control');
  await act(async () => {
    node.props.onPress?.({});
  });
  await screen.settle();
}

/** The pressable that shows `words`. */
const showing = (screen: Drawn, words: string) =>
  pressables(screen).find((n) =>
    n.findAll((c) => (c.type as unknown) === 'Text').some((t) => t.children.join('') === words),
  );

describe('finding devices on the phone with a screen reader', () => {
  it('names each row’s buttons and fields after its device, at the phone’s 48', async () => {
    const dw = homeDiscoveryWords('en');
    const screen = await draw();
    const names = checkboxes(screen).map(labelOf);
    expect(names.every((name) => name !== '')).toBe(true);
    for (const box of checkboxes(screen)) {
      expect(styleOf(box).width).toBeGreaterThanOrEqual(48);
      expect(styleOf(box).height).toBeGreaterThanOrEqual(48);
    }
    // Ignore says whose, on every row that has it; no bare “Ignore” is left for a screen reader.
    const ignore = screen.buttons().filter((b) => b.label.startsWith(`${dw.ignore}: `));
    expect(ignore.length).toBeGreaterThan(0);
    expect(screen.buttons().some((b) => b.label === dw.ignore)).toBe(false);
    for (const name of names) expect(ignore.some((b) => b.label === `${dw.ignore}: ${name}`)).toBe(true);
    // A Hue Bridge's Pair says which bridge.
    const pair = connectorDirectoryWords('en').action.pair;
    expect(screen.buttons().some((b) => b.label.startsWith(`${pair}: `))).toBe(true);
    expect(screen.buttons().some((b) => b.label === pair)).toBe(false);
    // A group's count is said as a count, not a bare number.
    const counts = screen
      .all('Text')
      .filter((t) => /^\d+$/.test(t.children.join('')) && t.props.accessibilityLabel);
    expect(counts.length).toBeGreaterThan(0);
    for (const count of counts) expect(labelOf(count)).toBe(dw.groupCount(Number(count.children.join(''))));
    // The switch at the foot is named.
    expect(screen.all('Switch').map(labelOf)).toContain(dw.showIgnored);
  });

  it('starts unchecked, looks only on request, and clears a previous selection after a scan', async () => {
    const here = hereOf();
    const calls = vi.spyOn(here.app, 'call');
    const screen = await draw('en', here);
    const w = homeDiscoveryWords('en');
    expect(calls.mock.calls.some(([name]) => name === 'discovery.scan')).toBe(false);
    expect(checkboxes(screen).every((n) => !n.props.accessibilityState.checked)).toBe(true);
    await press(checkboxes(screen)[0], screen);
    expect(screen.buttons().some((b) => b.label === w.addSelected(1))).toBe(true);
    await press(showing(screen, w.scanAgain), screen);
    expect(calls.mock.calls.filter(([name]) => name === 'discovery.scan')).toHaveLength(1);
    expect(checkboxes(screen).every((n) => !n.props.accessibilityState.checked)).toBe(true);
    expect(calls.mock.calls.some(([name]) => name === 'discovery.add')).toBe(false);
    await screen.unmount();
  });

  it('drops a password when changing maker or submitting a probe', async () => {
    const screen = await draw();
    const w = homeDiscoveryWords('en');
    await press(showing(screen, w.manualToggle), screen);
    const select = (maker: 'shelly' | 'homewizard') =>
      press(
        pressables(screen).find(
          (n) => labelOf(n) === formatHomeMaker(maker, 'en') && n.props.accessibilityRole === 'radio',
        ),
        screen,
      );
    const password = () => screen.all('TextInput').find((n) => labelOf(n) === w.passwordPlaceholder);
    await select('shelly');
    expect(password()?.props.secureTextEntry).toBe(true);
    await act(async () => password()?.props.onChangeText('test'));
    await select('homewizard');
    expect(password()).toBeUndefined();
    await select('shelly');
    expect(password()?.props.value).toBe('');
    await act(async () => {
      password()?.props.onChangeText('test');
      screen
        .all('TextInput')
        .find((n) => labelOf(n) === w.manualAddress)
        ?.props.onChangeText('10.100.20.42');
    });
    expect(password()?.props.value).toBe('');
    await act(async () => password()?.props.onChangeText('test'));
    expect(password()?.props.value).toBe('test');
    await press(showing(screen, w.manualTest), screen);
    expect(password()?.props.value).toBe('');
    await screen.unmount();
  });

  it('says what the look on the network found once it is there', async () => {
    const say = vi.spyOn(AccessibilityInfo, 'announceForAccessibility');
    await draw();
    const dw = homeDiscoveryWords('en');
    const said = say.mock.calls.map(([words]) => words);
    expect(
      said.some((words) => /^\d+ /.test(words) && words === dw.groupCount(Number(words.split(' ')[0]))),
    ).toBe(true);
    expect(said).not.toContain(dw.scanning);
  });

  it('labels the maker and generation as groups of choices, names the switch, and says a test’s answer', async () => {
    (Platform as { OS: string }).OS = 'ios';
    const dw = homeDiscoveryWords('nl');
    const screen = await draw('nl');
    await press(showing(screen, dw.manualToggle), screen);

    const groups = () =>
      screen
        .all('View')
        .filter((n) => n.props.accessibilityRole === 'radiogroup')
        .map(labelOf);
    expect(groups()).toContain(dw.manualMaker);
    const radios = () => pressables(screen).filter((n) => n.props.accessibilityRole === 'radio');
    for (const radio of radios()) expect(styleOf(radio).minHeight).toBeGreaterThanOrEqual(48);
    await press(
      radios().find((r) => labelOf(r) === formatHomeMaker('shelly', 'nl')),
      screen,
    );
    expect(groups()).toContain(dw.manualGeneration);
    expect(radios().filter((r) => labelOf(r).startsWith('Gen ')).length).toBe(4);
    expect(screen.all('Switch').map(labelOf)).toContain(dw.manualSleeps);

    // A test's answer arrives in a polite region, and is said on an iPhone too.
    const say = vi.spyOn(AccessibilityInfo, 'announceForAccessibility');
    const address = screen.all('TextInput').find((n) => labelOf(n) === dw.manualAddress);
    await act(async () => {
      address?.props.onChangeText?.('10.100.20.42');
    });
    await screen
      .buttons()
      .find((b) => b.label === dw.manualTest)
      ?.press();
    const result = () =>
      [...screen.all('Text'), ...screen.all('View')].find(
        (n) => n.props.testID === 'home-discovery-manual-result',
      );
    await until(screen, () => result() !== undefined);
    expect(result()?.props.accessibilityLiveRegion).toBe('polite');
    const text = (n: ReactTestInstance): string =>
      n.children.map((c) => (typeof c === 'string' ? c : text(c))).join('');
    const shown = result();
    if (!shown) throw new Error('no answer shown');
    expect(say.mock.calls.map(([words]) => words)).toContain(text(shown));
  });
});
