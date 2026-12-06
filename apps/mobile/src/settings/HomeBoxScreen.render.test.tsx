/**
 * Settings → Whombat Home on the phone, drawn over the demo world's made-up Home box: the letters sheet pairs it, a
 * wrong try says so, and unpairing brings back Pair a Home box. Words from the shared tree.
 */
import { homeBoxWords } from '@whombat/client/home-box';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import type { ReactNode } from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { BurrowProvider } from '../data/BurrowProvider';
import { FIXTURE_BURROW } from '../data/config';
import { demoHomeBox } from '../fixtures/homeBox';
import { renderOnPhone } from '../test/render';
import { SettingsHomeBoxScreen } from './HomeBoxScreen';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
// The settings cards' parts draw the avatars, which a test can't load; plain stand-ins with the same words.
vi.mock('../managed/ui', async () => {
  const { createElement } = await import('react');
  const { Text, View } = await import('react-native');
  return {
    Card: ({ children }: { children: ReactNode }) => createElement(View, null, children),
    ErrorLine: ({ text }: { text?: string | null }) => (text ? createElement(Text, null, text) : null),
    IconTile: () => null,
  };
});
vi.mock('../navigation/hooks', () => ({
  useAppNavigation: () => ({ navigate: () => {}, goBack: () => {}, canGoBack: () => true }),
}));
vi.mock('@react-navigation/native', () => ({ useRoute: () => ({ params: undefined }) }));
// The page's frame (its back bar and scrolling) is every page's; drawn here as its parts alone.
vi.mock('./SettingsPages', () => ({
  SettingsPage: ({ children }: { children: ReactNode }) => children,
  usePageWords: () => ({ homebox: { title: 'Whombat Home' } }),
}));

const W = homeBoxWords('en');

async function draw() {
  const screen = await renderOnPhone(
    <BurrowProvider slug={FIXTURE_BURROW} mode="fixtures" clock={() => new Date()} renderState={() => null}>
      <SettingsHomeBoxScreen />
    </BurrowProvider>,
    { inner: createFixtureFetch() },
  );
  await screen.settle();
  const button = (label: string) => screen.buttons().find((b) => b.label === label);
  const press = async (label: string) => {
    const b = button(label);
    if (!b) throw new Error(`no ${label}`);
    await b.press();
    await screen.settle();
  };
  const type = async (text: string) => {
    const field = screen.all('TextInput').find((n) => n.props.accessibilityLabel === W.pairDialog.letters);
    if (!field) throw new Error('no letters field');
    await act(async () => {
      field.props.onChangeText(text);
    });
  };
  return { screen, button, press, type };
}

describe('Settings → Whombat Home on the phone', () => {
  it('pairs with the letters, refuses wrong ones and unpairs', async () => {
    const { screen, button, press, type } = await draw();
    const box = demoHomeBox({ owner: 'Mara' });
    box.reset('waiting');
    await screen.settle();
    expect(screen.texts()).toContain(W.page.unpairedTitle);

    await press(W.page.pair);
    // The demo has no Home box screen to read: the sheet says its letters.
    const shown = box.box.letters() as string;
    expect(screen.texts().some((t) => t.includes(`${shown.slice(0, 3)} ${shown.slice(3)}`))).toBe(true);
    expect(button(W.pairDialog.submit)?.disabled).toBe(true);

    await type('aaaaaa');
    await press(W.pairDialog.submit);
    expect(screen.texts()).toContain(W.errors.wrongLetters);

    await type((box.box.letters() as string).toLowerCase());
    await press(W.pairDialog.submit);
    expect(screen.texts()).toContain(W.page.boxTitle);
    expect(screen.texts()).toContain(W.page.connected);
    // The Home box's own rows, once it answers: what it reads (with its Devices), updates, backups, wall screens.
    const order = [W.page.away, W.box.reads, W.box.updates, W.box.backups, W.page.whoSees, W.box.wallScreens];
    expect(order.map((title) => screen.texts().indexOf(title))).toEqual(
      order.map((title) => screen.texts().indexOf(title)).sort((a, b) => a - b),
    );
    expect(screen.texts()).toContain(W.box.wallScreens);
    expect(screen.all('Pressable').some((n) => n.props.accessibilityLabel === W.box.readsDevices)).toBe(true);

    await press(W.page.unpair);
    await press(W.unpairDialog.submit);
    expect(screen.texts()).toContain(W.page.unpairedTitle);
    await screen.unmount();
  });
});
