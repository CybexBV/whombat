/**
 * The Account page from Whombat Home's first screen, for a person signed in with no home on the phone: it opens with
 * their email and Delete account (no home's pages around it); Back and Android's back go to the first screen; with the
 * deletion screen open, Android's back closes that first.
 */
import { accountPageWords, type ControlApi } from '@whombat/client/managed';
import { createElement, type ReactNode } from 'react';
import { Pressable } from 'react-native';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteAccountWords } from '../managed/accountDeletion';
import { type PhoneAccount, PhoneFrameContext } from '../managed/phoneFrame';
import { renderOnPhone } from '../test/render';
import { HomeAccountRoot } from './HomeAccountRoot';

vi.mock('../product', () => ({ PRODUCT: 'home', IS_HOME: true, APP_ID: 'com.whombat.home' }));
const back = vi.hoisted(() => ({ listeners: [] as (() => boolean)[] }));
vi.mock('react-native', async (original) => ({
  ...(await original<typeof import('react-native')>()),
  BackHandler: {
    addEventListener: (_: string, listener: () => boolean) => {
      back.listeners.push(listener);
      return { remove: () => back.listeners.splice(back.listeners.indexOf(listener), 1) };
    },
  },
}));
// The navigator draws its one page; nothing is under it, so the page's Back goes to `onBack`.
vi.mock('@react-navigation/native', () => ({
  DarkTheme: { dark: true, colors: {} },
  DefaultTheme: { dark: false, colors: {} },
  NavigationContainer: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('@react-navigation/native-stack', () => ({
  createNativeStackNavigator: () => ({
    Navigator: ({ children }: { children?: ReactNode }) => children,
    Screen: ({ children }: { children: () => ReactNode }) => children(),
  }),
}));
vi.mock('../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: vi.fn(), goBack: vi.fn(), canGoBack: () => false }),
}));
// No home on this phone.
vi.mock('./native', () => ({
  nativeHomeDevice: () => ({ own: { list: () => [], subscribe: () => () => {} } }),
}));
vi.mock('../managed/secureStore', () => ({
  secureStore: { get: async () => null, set: async () => {}, remove: async () => {} },
}));
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/headers', () => ({
  Screen: ({ children }: { children?: ReactNode }) => children,
  BackBar: ({ label, onPress }: { label: string; onPress: () => void }) =>
    createElement(Pressable, { accessibilityRole: 'button', accessibilityLabel: `Back: ${label}`, onPress }),
}));

const EMAIL = 'noor@burrowhq.example';
const W = deleteAccountWords('en', 'home');
const A = accountPageWords('en').screen;

async function draw() {
  const onBack = vi.fn();
  const deleteAccount = vi.fn(async () => {});
  const account: PhoneAccount = {
    email: EMAIL,
    control: { deleteAccount } as unknown as ControlApi,
    signOut: vi.fn(),
    afterDelete: vi.fn(async () => {}),
  };
  const drawn = await renderOnPhone(
    <PhoneFrameContext.Provider value={{ account, onSignIn: () => {} }}>
      <HomeAccountRoot onBack={onBack} />
    </PhoneFrameContext.Provider>,
  );
  await drawn.settle();
  const press = async (label: string) => {
    const found = drawn.buttons().find((b) => b.label === label);
    if (!found) throw new Error(`no button “${label}”`);
    await found.press();
  };
  const androidBack = async () => {
    await act(async () => {
      back.listeners.at(-1)?.();
    });
  };
  return { drawn, onBack, deleteAccount, press, androidBack };
}

beforeEach(() => {
  back.listeners.length = 0;
});

describe('the Account page from Home’s first screen', () => {
  it('opens with no home, with the email and Delete account', async () => {
    const { drawn, deleteAccount } = await draw();
    expect(drawn.texts()).toEqual(expect.arrayContaining([A.title, A.email, EMAIL]));
    expect(drawn.buttons().map((b) => b.label)).toContain(W.entry);
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it('goes back to the first screen with Back and with Android’s back', async () => {
    const { onBack, press, androidBack } = await draw();
    await press('Back: Whombat Home');
    expect(onBack).toHaveBeenCalledTimes(1);
    await androidBack();
    expect(onBack).toHaveBeenCalledTimes(2);
  });

  it('closes the deletion screen first on Android’s back', async () => {
    const { drawn, onBack, press, androidBack } = await draw();
    await press(W.entry);
    expect(drawn.texts()).toContain(W.title);
    await androidBack();
    expect(drawn.texts()).not.toContain(W.title);
    expect(onBack).not.toHaveBeenCalled();
    await androidBack();
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
