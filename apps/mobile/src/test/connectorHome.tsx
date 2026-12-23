/**
 * The phone's connector pages over one made-up Home box, for their render tests: a home with the box's own answers, the
 * page drawn on it, and pressing and typing as a person does. A test file mocks the navigation and the page's frame
 * itself (`connectorPages.render.test.tsx`).
 */
import {
  connectorDirectoryWords,
  homeAppApi,
  homeBoxName,
  homeBoxStatus,
  homeConnectionView,
  homePowers,
  homeSessionApi,
} from '@whombat/client/home-box-app';
import { createFakeHomeApp } from '@whombat/client/home-box-app/fake';
import type { ComponentProps } from 'react';
import { act } from 'react-test-renderer';
import { expect, vi } from 'vitest';
import { HomeConnectorDirectory } from '../homeBoxApp/HomeConnectorDirectory';
import { type HomeBoxHere, HomeBoxHereProvider } from '../homeBoxApp/here';
import { HomeWebHostProvider } from '../homeBoxApp/questionHost';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { ThemeProvider } from '../theme/theme';
import { renderOnPhone } from './render';

export type Options = Parameters<typeof createFakeHomeApp>[0];
export type Screen = Awaited<ReturnType<typeof renderOnPhone>>;
const open = new Set<Screen>();
/** After each test: nothing drawn stays. */
export async function closeScreens() {
  for (const screen of open) await screen.unmount();
  open.clear();
}
/** For a test that draws the page itself. */
export const keep = (screen: Screen) => {
  open.add(screen);
  return screen;
};

export function fixture(options: Options = {}) {
  const as = options.as ?? 'owner';
  const fake = createFakeHomeApp({ empty: true, route: 'home_network', ...options, as });
  const app = homeAppApi(() => fake.session);
  const state = fake.connection.state();
  const entry = fake.entry();
  const name = homeBoxName(entry);
  const here: HomeBoxHere = {
    box: fake.box,
    entry,
    name,
    connection: fake.connection,
    state,
    app,
    view: homeConnectionView(state, { home: name, hadOpen: true, ways: 1, app: 'phone' }, 'en'),
    api: homeSessionApi({ app, status: () => homeBoxStatus(entry, state, { openedAt: null }) }),
    role: as,
    powers: homePowers(as),
    forget: vi.fn(),
  };
  return { here, fake };
}

export async function until(screen: Screen, check: () => boolean) {
  for (let tries = 0; tries < 75 && !check(); tries++) await screen.settle();
  expect(check()).toBe(true);
}
export async function press(screen: Screen, label: string) {
  const button = screen.buttons().find((b) => b.label === label);
  expect(button?.disabled, 'enabled button').toBe(false);
  await button?.press();
  await screen.settle();
}
export async function search(screen: Screen, query: string) {
  await act(async () => screen.all('TextInput')[0]?.props.onChangeText(query));
  await screen.settle();
}
export const element = (
  here: HomeBoxHere,
  browser = vi.fn(async (_url: string) => ({ type: 'cancel' })),
  props: Partial<ComponentProps<typeof HomeConnectorDirectory>> = {},
) => (
  <HomeBoxHereProvider value={here}>
    <HomeWebHostProvider
      value={{
        origin: 'https://app.example.com',
        opener: { platform: 'ios', browser, system: vi.fn(), watch: vi.fn() },
      }}
    >
      <HomeConnectorDirectory here={here} back="Settings" {...props} />
    </HomeWebHostProvider>
  </HomeBoxHereProvider>
);
/** `scrollTo` and `focus` stand in for what a drawn element's own handle does. */
export async function draw(
  { here, fake } = fixture(),
  locale = 'en',
  scrollTo?: () => void,
  focus?: () => void,
) {
  const browser = vi.fn(async (_url: string) => ({ type: 'cancel' }));
  const calls = vi.spyOn(fake.session, 'call');
  const page = element(here, browser);
  const screen = await renderOnPhone(
    locale === 'nl' ? (
      <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: 'dark' })}>{page}</ThemeProvider>
    ) : (
      page
    ),
    {
      locale,
      ...(scrollTo || focus
        ? {
            nodeMock: ({ props }) => ({
              label: props.accessibilityLabel,
              scrollTo: scrollTo ?? (() => {}),
              scrollToEnd: () => {},
              focus: focus ?? (() => {}),
            }),
          }
        : {}),
    },
  );
  keep(screen);
  await until(screen, () => !screen.texts().includes(connectorDirectoryWords(locale).access.loading));
  await screen.settle();
  const requested = () => calls.mock.calls.map(([call]) => call);
  return { here, fake, screen, browser, requested };
}
export const tile = (screen: Screen, family: string) =>
  screen.all('Pressable').find((n) => n.props.testID === `connector-tile-${family}`);
/** The connector's page, from its tile: something found or connected has a card of the same name. */
export async function openTile(screen: Screen, family: string) {
  await until(screen, () => !!tile(screen, family));
  await act(async () => tile(screen, family)?.props.onPress());
  await screen.settle();
}
/** The one button that does `verb` for the thing with this name or address. */
export async function pressFor(screen: Screen, verb: string, what: string) {
  const find = () =>
    screen.buttons().find((b) => b.label.startsWith(`${verb}, `) && b.label.includes(what) && !b.disabled);
  await until(screen, () => !!find());
  await find()?.press();
  await screen.settle();
}
export const testID = (screen: Screen, id: string) => screen.all('View').some((v) => v.props.testID === id);
/** Opens a fold when it is closed. */
export async function unfold(screen: Screen, label: string) {
  const fold = screen.all('Pressable').find((n) => n.props.accessibilityLabel === label);
  if (fold && !fold.props.accessibilityState?.expanded) await act(async () => fold.props.onPress());
}

export const said = (screen: Screen) => screen.texts().join('\n');
export const field = (screen: Screen, label: string) =>
  screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
export async function type(screen: Screen, label: string, value: string) {
  await until(screen, () => !!field(screen, label));
  await act(async () => field(screen, label)?.props.onChangeText(value));
}
/** Waits for the button and presses it. */
export async function pressSoon(screen: Screen, label: string) {
  await until(screen, () => screen.buttons().some((b) => b.label === label && !b.disabled));
  await press(screen, label);
}
/** A tick box or one of several options. */
export async function tick(screen: Screen, label: string) {
  const find = () =>
    screen
      .all('Pressable')
      .find(
        (n) =>
          ['checkbox', 'radio'].includes(n.props.accessibilityRole) && n.props.accessibilityLabel === label,
      );
  await until(screen, () => !!find());
  await act(async () => find()?.props.onPress());
}
