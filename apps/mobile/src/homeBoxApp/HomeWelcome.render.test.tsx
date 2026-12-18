/**
 * Whombat Home's own first screen: what Home is and Add a Whombat Home on a new phone, no Whombat and no account in the
 * way; the phone's homes, each one tap; your passkey where the phone has one; and the account, which Home needs only for
 * Link: signed in as, sign in, or that control can't be reached while the homes still open. In English and Dutch.
 */

import { memoryOwnHomeBoxStore } from '@whombat/client/home-box-app';
import type { ControlApi } from '@whombat/client/managed';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';
import { HomeWelcome } from './HomeWelcome';

vi.mock('../ui/haptics', () => ({ haptic: vi.fn() }));
// The Whombat mark is drawn with react-native-svg, which a test doesn't load.
vi.mock('../ui/WhombatLogo', () => ({ WhombatLogo: () => null }));
vi.mock('../ui/screenBottom', () => ({ useBottomRoom: () => 0 }));
// Following the keyboard runs on the display thread, which a test hasn't got.
vi.mock('../ui/keyboard', () => ({
  KeyboardAvoidingView: ({ children }: { children?: unknown }) => children,
}));
vi.mock('../ui/sheet', () => ({
  Sheet: ({ visible, children }: { visible: boolean; children?: unknown }) => (visible ? children : null),
  useAfterSheet: () => ({ later: (fn: () => void) => fn(), onDismissed: () => {} }),
}));
// A home's ⋯ menu: none is opened here.
vi.mock('../ui/nativeMenu', () => ({
  hasNativeMenu: false,
  NativeMenu: ({ children }: { children?: unknown }) => children,
  MenuSheet: () => null,
}));
// No newer app in these cases: the first screen's update row has its own tests.
vi.mock('../managed/useAppUpdate', () => ({ useAppUpdate: () => null }));
vi.mock('../settings/UpdateCard', () => ({ UpdateRow: () => null }));
// Your passkey's button asks the phone's passkeys, which a test hasn't got: a plain button with its words.
vi.mock('../managed/YourPasskeyButton', async () => {
  const { createElement } = await import('react');
  const { Pressable } = await import('react-native');
  return {
    YourPasskeyButton: ({ onPress }: { onPress: () => void }) =>
      createElement(Pressable, {
        accessibilityRole: 'button',
        accessibilityLabel: 'Use your passkey',
        onPress,
      }),
  };
});

const BOX = '12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
const control = {} as ControlApi;

function draw(input: {
  homes?: boolean;
  account?: Parameters<typeof HomeWelcome>[0]['account'];
  passkey?: boolean;
  locale?: string;
}) {
  const own = memoryOwnHomeBoxStore();
  if (input.homes)
    own.put({
      box: BOX,
      fingerprint: 'NHZRP-4ZBFM-2NR2L-4L5XF-4M4GB',
      name: 'Linden Lane',
      handle: 'nhzrp4zb',
      address: '192.168.1.40',
      ownLink: false,
      joined: '2026-12-09T19:30:00+01:00',
    });
  const calls = {
    open: vi.fn(),
    add: vi.fn(),
    signIn: vi.fn(),
    signOut: vi.fn(),
    passkey: vi.fn(async () => {}),
  };
  const drawn = renderOnPhone(
    <HomeWelcome
      own={own}
      control={control}
      account={input.account ?? { kind: 'signedOut' }}
      onOpen={calls.open}
      onAdd={calls.add}
      onSignIn={calls.signIn}
      onSignOut={calls.signOut}
      onPasskey={input.passkey ? calls.passkey : undefined}
    />,
    { locale: input.locale ?? 'en' },
  );
  return { drawn, calls };
}

const button = (buttons: { label: string; press: () => Promise<void> }[], label: string) => {
  const found = buttons.find((b) => b.label === label);
  if (!found) throw new Error(`no button “${label}” in ${buttons.map((b) => b.label).join(', ')}`);
  return found;
};

describe('Whombat Home’s first screen', () => {
  it('starts a new phone on adding a home, with no Whombat and no account in the way', async () => {
    const { drawn, calls } = draw({});
    const screen = await drawn;
    const texts = screen.texts().join('\n');
    expect(texts).toContain('Whombat Home');
    expect(texts).toContain('without an account');
    expect(texts).not.toMatch(/Join a Whombat|Your Whombats/);
    await button(screen.buttons(), 'Add a Whombat Home').press();
    expect(calls.add).toHaveBeenCalledOnce();
    await button(screen.buttons(), 'Sign in with a Whombat account').press();
    expect(calls.signIn).toHaveBeenCalledOnce();
  });

  it('lists the phone’s homes, and offers your passkey where the phone has one', async () => {
    const { drawn, calls } = draw({ homes: true, passkey: true });
    const screen = await drawn;
    expect(screen.texts().join('\n')).toContain('Linden Lane');
    const labels = screen.buttons().map((b) => b.label);
    expect(labels.some((l) => /passkey/i.test(l))).toBe(true);
    // The row opens the home; its gear opens the home's Settings.
    const rows = screen.buttons().filter((b) => b.label.includes('Linden Lane'));
    for (const row of rows) await row.press();
    expect(calls.open.mock.calls).toEqual(expect.arrayContaining([[BOX], [BOX, 'settings']]));
  });

  it('says who is signed in, with a way to sign out, and keeps the homes when control can’t be reached', async () => {
    const signedIn = await draw({ account: { kind: 'signedIn', email: 'noor@example.com' } }).drawn;
    expect(signedIn.texts().join('\n')).toContain('noor@example.com');
    expect(signedIn.buttons().map((b) => b.label)).toContain('Sign out');
    const offline = await draw({ homes: true, account: { kind: 'unreachable' } }).drawn;
    const texts = offline.texts().join('\n');
    expect(texts).toContain('can’t be reached');
    expect(texts).toContain('Linden Lane');
  });

  it('speaks Dutch', async () => {
    const screen = await draw({ locale: 'nl' }).drawn;
    const texts = screen.texts().join('\n');
    expect(texts).toContain('zonder account');
    expect(screen.buttons().map((b) => b.label)).toContain('Inloggen met een Whombat-account');
  });
});
