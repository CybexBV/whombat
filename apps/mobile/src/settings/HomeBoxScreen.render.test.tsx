/**
 * Settings → Whombat Home on the phone, drawn over the demo world's made-up Home box: the letters sheet pairs it, a
 * wrong try says so, and unpairing brings back Pair a Home box. An owner sets what it reads, says the recovery code is
 * written down, restores with it and deletes a kept backup, which stays listed once unpaired. At Home API 1.2 the
 * owner's Control switch comes first and pauses all control at once, and lets it go on again. Words from the shared tree.
 */
import { homeBoxWords, homeSetupWords } from '@whombat/client/home-box';
import { FAKE_RECOVERY_CODE } from '@whombat/client/home-box/fake';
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
// Home's place states (which the setup parts share) draw the agent's figure, which a test can't load.
vi.mock('../ui/place', () => ({ PlaceState: () => null }));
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
const S = homeSetupWords('en');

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
  const type = async (text: string, label = W.pairDialog.letters) => {
    const field = screen.all('TextInput').find((n) => n.props.accessibilityLabel === label);
    if (!field) throw new Error(`no ${label} field`);
    await act(async () => {
      field.props.onChangeText(text);
    });
  };
  // The made-up Home box answers a few turns later than the page asks: wait for what should show, a little at most.
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 20 && !check(); i++) await screen.settle();
  };
  return { screen, button, press, type, until };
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

  it('lets an owner change what it reads, restore with the recovery code and delete kept backups', async () => {
    demoHomeBox({ owner: 'Mara' }).reset('paired');
    const { screen, button, press, type, until } = await draw();
    const texts = () => screen.texts();
    const shows = async (text: string) => {
      await until(() => texts().includes(text));
      expect(texts()).toContain(text);
    };
    await shows(S.sources.makers.victron);

    // What it reads: an address off the home network is refused under its field, and nothing is sent.
    await press(`${S.sources.change}: ${S.sources.title}`);
    await type('8.8.8.8', `${S.sources.makers.victron}: ${S.sources.address}`);
    await press(S.sources.save);
    await shows(S.sources.badAddress);
    await press(S.sources.cancel);

    // The recovery code is written down: the Home box stops showing it.
    await shows(S.recovery.onScreen);
    await press(S.recovery.wroteIt);
    await shows(S.recovery.written);

    // Restore waits for the whole code; a wrong one says so and changes nothing, the right one restores.
    await press(S.backups.restore);
    expect(button(S.backups.restoreSubmit)?.disabled).toBe(true);
    await type('ABCD-EFGH-JKMN-PQRT-VWXY-2346-7899', S.backups.recoveryCode);
    await press(S.backups.restoreSubmit);
    await shows(W.errors.wrongRecoveryCode);
    await type(FAKE_RECOVERY_CODE.toLowerCase().replaceAll('-', ' '), S.backups.recoveryCode);
    await press(S.backups.restoreSubmit);
    await until(() => !texts().includes(W.errors.wrongRecoveryCode));
    expect(texts()).not.toContain(W.errors.wrongRecoveryCode);

    // A kept backup deleted goes from the list; the others stay after unpairing.
    const deletes = () => screen.buttons().filter((b) => b.label.startsWith('Delete the backup from'));
    expect(deletes()).toHaveLength(3);
    await deletes()[2]?.press();
    await screen.settle();
    await press(S.backups.delete);
    await until(() => deletes().length === 2);
    expect(deletes()).toHaveLength(2);
    await press(W.page.unpair);
    await press(W.unpairDialog.submit);
    await shows(S.backups.unpairedTitle);
    await until(() => deletes().length === 2);
    expect(deletes()).toHaveLength(2);
    await screen.unmount();
  });

  it('starts the Home box card with the Control switch, which pauses all control at once and turns it back on', async () => {
    const demo = demoHomeBox({ owner: 'Mara' });
    demo.reset('paired');
    const sent = vi.spyOn(demo.box, 'call');
    const { screen, until } = await draw();
    const control = () => screen.all('Switch').find((n) => n.props.accessibilityLabel === W.control.setting);
    await until(() => control()?.props.disabled === false);
    expect(control()?.props.value).toBe(true);
    expect(screen.texts()).toContain(W.control.settingOnNote);
    // The Control row comes before the link.
    expect(screen.texts().indexOf(W.control.setting)).toBeLessThan(screen.texts().indexOf(W.page.link));
    expect(screen.texts()).toContain(W.page.whoSeesTextSwitching);

    await act(async () => {
      control()?.props.onValueChange(false);
    });
    await until(() => screen.texts().includes(W.control.settingPausedNote));
    expect(sent.mock.calls.map(([c]) => c)).toContainEqual(
      expect.objectContaining({ call: 'pause.set', input: { paused: true } }),
    );
    expect(control()?.props.value).toBe(false);

    await act(async () => {
      control()?.props.onValueChange(true);
    });
    await until(() => screen.texts().includes(W.control.settingOnNote));
    expect(sent.mock.calls.map(([c]) => c)).toContainEqual(
      expect.objectContaining({ call: 'pause.set', input: { paused: false } }),
    );
    expect(control()?.props.value).toBe(true);
    sent.mockRestore();
    await screen.unmount();
  });
});
