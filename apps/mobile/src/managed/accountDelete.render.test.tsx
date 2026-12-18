/**
 * Delete account on the phone's Account screen, as Whombat Home's build draws it (in light and dark): offered only
 * where the app gives the screen a way to finish it, apart at the foot; it opens the deletion screen with Home's words
 * (both apps, the homes stay); nothing is sent until the account's email is typed and “Delete my account” pressed; a
 * refusal is said and the person stays signed in; Back and Android's back return to the account; once control has
 * deleted it, the app's own sign-out runs and the screen says the account is gone. Dutch too.
 */
import { accountPageWords, type ControlApi, ControlError } from '@whombat/client/managed';
import { type ReactNode, useState } from 'react';
import { Linking, Pressable } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryStore, STORAGE_KEYS } from '../lib/kv';
import { renderOnPhone } from '../test/render';
import { Text } from '../theme/Text';
import { ThemeProvider, useTheme } from '../theme/theme';
import { AccountScreen } from './AccountScreen';
import { deleteAccountWords } from './accountDeletion';
import { type PhoneAccount, PhoneFrameContext } from './phoneFrame';

// Whombat Home's build: the words of the product this screen shows in.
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
vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
// The phone's Keychain or Keystore isn't there in a test; this screen keeps nothing in it.
vi.mock('./secureStore', () => ({
  secureStore: { get: async () => null, set: async () => {}, remove: async () => {} },
}));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../avatars/Avatars', () => ({ HumanAvatar: () => null, WhombatAvatar: () => null }));
vi.mock('../navigation/appNavigation', () => ({
  useAppNavigation: () => ({ navigate: vi.fn(), goBack: vi.fn(), canGoBack: () => true }),
}));
// The page's frame as its words and a Back button named for where it goes.
vi.mock('../ui/headers', async () => {
  const { createElement } = await import('react');
  return {
    Screen: ({ children }: { children?: ReactNode }) => children,
    BackBar: ({ label, onPress }: { label: string; onPress: () => void }) =>
      createElement(Pressable, {
        accessibilityRole: 'button',
        accessibilityLabel: `Back: ${label}`,
        onPress,
      }),
  };
});

const EMAIL = 'mara@burrowhq.example';
type Drawn = Awaited<ReturnType<typeof renderOnPhone>>;

/** The account's control: Link isn't asked here, and deleting answers as `answer` says. */
function fakeControl(answer: () => Promise<void>) {
  const deleteAccount = vi.fn(answer);
  return { control: { deleteAccount } as unknown as ControlApi, deleteAccount };
}

/** The app around the screen: the account, signed in until its own sign-out (`out.current`) runs. */
function App({ account, out }: { account: PhoneAccount; out: { current: (() => void) | null } }) {
  const [signedIn, setSignedIn] = useState<PhoneAccount | null>(account);
  out.current = () => setSignedIn(null);
  return (
    <PhoneFrameContext.Provider value={{ account: signedIn, onSignIn: () => {} }}>
      <AccountScreen />
    </PhoneFrameContext.Provider>
  );
}

/** The theme's name, so a test checks it drew in the one it asked for. */
function ThemeName() {
  return <Text>{`theme:${useTheme().dark ? 'dark' : 'light'}`}</Text>;
}

async function draw(
  options: {
    answer?: () => Promise<void>;
    afterDelete?: boolean;
    theme?: 'light' | 'dark';
    locale?: string;
  } = {},
) {
  const { control, deleteAccount } = fakeControl(options.answer ?? (async () => {}));
  const signOut = vi.fn();
  const out: { current: (() => void) | null } = { current: null };
  // The app's own sign-out: the account goes from the frame.
  const afterDelete = vi.fn(async () => out.current?.());
  const account: PhoneAccount = {
    email: EMAIL,
    control,
    signOut,
    ...(options.afterDelete !== false && { afterDelete }),
  };
  const drawn = await renderOnPhone(
    <ThemeProvider store={memoryStore({ [STORAGE_KEYS.theme]: options.theme ?? 'light' })}>
      <ThemeName />
      <App account={account} out={out} />
    </ThemeProvider>,
    { locale: options.locale ?? 'en' },
  );
  drawing.push(drawn);
  await drawn.settle();
  return { drawn, deleteAccount, afterDelete, signOut };
}

const button = (drawn: Drawn, label: string) => {
  const found = drawn.buttons().find((b) => b.label === label);
  if (!found) throw new Error(`no button “${label}” in ${drawn.buttons().map((b) => b.label)}`);
  return found;
};

async function type(drawn: Drawn, text: string) {
  const [input] = drawn.all('TextInput');
  await act(async () => {
    input?.props.onChangeText(text);
  });
}

const W = deleteAccountWords('en', 'home');
const A = accountPageWords('en').screen;

const drawing: Drawn[] = [];

beforeEach(() => {
  back.listeners.length = 0;
});
afterEach(async () => {
  for (const drawn of drawing.splice(0)) await drawn.unmount();
});

it('keeps the Home account page when opening billing on Android', async () => {
  const open = vi.spyOn(Linking, 'openURL').mockResolvedValue(true);
  try {
    const { drawn } = await draw();
    await button(drawn, A.billing).press();
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/\/account\?app=home$/));
  } finally {
    open.mockRestore();
  }
});

describe('Delete account on the Account screen', () => {
  it('is offered only where the app finishes it, and opens nothing by itself', async () => {
    const without = await draw({ afterDelete: false });
    expect(without.drawn.buttons().map((b) => b.label)).not.toContain(W.entry);
    const offered = await draw();
    expect(offered.drawn.buttons().map((b) => b.label)).toContain(W.entry);
    expect(offered.drawn.texts()).not.toContain(W.title);
    expect(offered.deleteAccount).not.toHaveBeenCalled();
  });

  it.each(['light', 'dark'] as const)('says in Home’s words what goes and what stays (%s)', async (theme) => {
    const { drawn } = await draw({ theme });
    await button(drawn, W.entry).press();
    const texts = drawn.texts();
    expect(texts).toContain(`theme:${theme}`);
    expect(texts).toEqual(expect.arrayContaining([W.title, W.sub, ...W.deletedItems, ...W.keptItems, EMAIL]));
    // No assistant in Home: no tip under the screen.
    expect(texts).not.toContain(deleteAccountWords('en', 'whombat').tip);
    expect(button(drawn, `Back: ${A.title}`)).toBeTruthy();
  });

  it('sends nothing until the account’s email is typed, then once', async () => {
    const { drawn, deleteAccount, afterDelete } = await draw();
    await button(drawn, W.entry).press();
    expect(button(drawn, W.go).disabled).toBe(true);
    await type(drawn, 'someone@burrowhq.example');
    expect(button(drawn, W.go).disabled).toBe(true);
    await button(drawn, W.go).press();
    expect(deleteAccount).not.toHaveBeenCalled();
    await type(drawn, ' Mara@BurrowHQ.example ');
    expect(button(drawn, W.go).disabled).toBe(false);
    await button(drawn, W.go).press();
    await drawn.settle();
    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(deleteAccount).toHaveBeenCalledWith('Mara@BurrowHQ.example');
    expect(afterDelete).toHaveBeenCalledTimes(1);
    // Signed out by the app: the screen says the account is gone and offers signing in again.
    expect(drawn.texts()).toContain(W.done);
    expect(drawn.buttons().map((b) => b.label)).toContain(accountPageWords('en').frame.signIn);
  });

  it('says a refusal and stays signed in', async () => {
    const { drawn, deleteAccount, afterDelete, signOut } = await draw({
      answer: async () => {
        throw new ControlError('subscription_live', 'refused');
      },
    });
    await button(drawn, W.entry).press();
    await type(drawn, EMAIL);
    await button(drawn, W.go).press();
    await drawn.settle();
    expect(deleteAccount).toHaveBeenCalledTimes(1);
    expect(drawn.texts()).toContain(W.errors.subscription_live);
    expect(afterDelete).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(button(drawn, W.go).disabled).toBe(false);
  });

  it('goes back to the account with Back and with Android’s back', async () => {
    const { drawn, deleteAccount } = await draw();
    await button(drawn, W.entry).press();
    await button(drawn, `Back: ${A.title}`).press();
    expect(drawn.texts()).not.toContain(W.title);
    expect(drawn.texts()).toContain(A.email);
    await button(drawn, W.entry).press();
    expect(drawn.texts()).toContain(W.title);
    let handled = false;
    await act(async () => {
      handled = back.listeners.at(-1)?.() ?? false;
    });
    expect(handled).toBe(true);
    expect(drawn.texts()).not.toContain(W.title);
    expect(back.listeners).toHaveLength(0);
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it('speaks Dutch', async () => {
    const NL = deleteAccountWords('nl', 'home');
    const { drawn } = await draw({ locale: 'nl' });
    await button(drawn, NL.entry).press();
    expect(drawn.texts()).toEqual(expect.arrayContaining([NL.title, NL.sub, ...NL.keptItems]));
  });
});
